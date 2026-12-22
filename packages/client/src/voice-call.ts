import {
    ConnectionState,
    DisconnectReason,
    MediaDeviceFailure,
    Room,
    RoomEvent,
    Track,
    type AudioCaptureOptions,
    type RemoteTrack,
} from 'livekit-client'
import { ClientApi, VoiceApiError } from './api.js'
import {
    TOPIC_BROWSER_READY,
    TOPIC_CONTROL,
    TOPIC_STATE,
    TOPIC_TRANSCRIPT,
    isAgentMessage,
    type AgentActivity,
    type AgentMessage,
    type Connection,
    type EndReason,
    type SessionView,
    type Speaker,
    type Started,
    type UserActivity,
} from './contracts.js'

export type CallStatus = 'idle' | 'queued' | 'connecting' | 'connected' | 'reconnecting' | 'left' | 'ended' | 'error'

export interface Turn {
    index: number
    speaker: Speaker
    text: string
    final: boolean
    offsetMs: number
}

export interface CallSnapshot {
    status: CallStatus
    /** Place in the queue, from 1; null when not waiting. */
    queuePosition: number | null
    agent: AgentActivity
    user: UserActivity
    paused: boolean
    muted: boolean
    /** The browser holds the sound back until the person clicks: offer a button for resumeAudio(). */
    audioBlocked: boolean
    /** No microphone. The room stays open: offer a button for enableMicrophone(). */
    micBlocked: boolean
    elapsedSeconds: number
    /** Null until the talk has started. */
    remainingSeconds: number | null
    turns: readonly Turn[]
    endReason: EndReason | null
    outcome: string
    /** A code of the server, or `duplicate_connection`, `connection_failed`, `connection_lost`. */
    error: string | null
}

/** Keep it, for example in sessionStorage, to return to the talk after a page reload. */
export interface CallHandle {
    sessionId: string
    clientToken: string
}

export interface VoiceCallOptions {
    /** Address of the voice server, without /v1. */
    baseUrl: string
    /** The answer of `POST /v1/sessions`, or the handle of a session to return to. */
    start: Started | CallHandle
    microphoneId?: string
    /** How long to try to get back into a dropped room, 120 s. */
    rejoinForMs?: number
    fetch?: typeof fetch
    /** For tests. */
    createRoom?: () => Room
}

const INITIAL: CallSnapshot = {
    status: 'idle',
    queuePosition: null,
    agent: 'connecting',
    user: 'silent',
    paused: false,
    muted: false,
    audioBlocked: false,
    micBlocked: false,
    elapsedSeconds: 0,
    remainingSeconds: null,
    turns: [],
    endReason: null,
    outcome: '',
    error: null,
}
const REJOIN_DELAYS_MS = [500, 1000, 2000, 4000, 8000]
/** The server's clock is read again this often; it also tells about an end we did not hear of. */
const REFRESH_MS = 20_000
const MIC_ERRORS = new Set([
    'NotAllowedError',
    'SecurityError',
    'NotFoundError',
    'NotReadableError',
    'OverconstrainedError',
    'AbortError',
])

/** The person has no working microphone. That must not end a call they are already in. */
export function isMicrophoneError(error: unknown): boolean {
    return (
        MediaDeviceFailure.getFailure(error) !== undefined ||
        (typeof DOMException !== 'undefined' && error instanceof DOMException && MIC_ERRORS.has(error.name))
    )
}

/**
 * One voice session in the browser. `subscribe` and `getSnapshot` fit React's
 * useSyncExternalStore; without React, read `getSnapshot()` in a listener.
 */
export class VoiceCall {
    private readonly api: ClientApi
    private readonly listeners = new Set<() => void>()
    private snapshot = INITIAL
    private handle: CallHandle | null = null
    private ticket: { id: string; token: string } | null = null
    private room: Room | null = null
    private audio: HTMLAudioElement | null = null
    private remote: MediaStream | null = null
    private microphoneId: string
    private connecting: Promise<void> | null = null
    private rejoining = false
    /** Set by leave() and end(): whatever is still in flight must stop. */
    private closed = false
    private wake: (() => void) | null = null
    private clock: { elapsedMs: number; remainingMs: number; at: number } | null = null
    private ticker: ReturnType<typeof setInterval> | null = null
    private lastRefresh = 0

    constructor(private readonly options: VoiceCallOptions) {
        this.api = new ClientApi(options.baseUrl, options.fetch ?? globalThis.fetch.bind(globalThis))
        this.microphoneId = options.microphoneId ?? 'default'
    }

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }
    readonly getSnapshot = (): CallSnapshot => this.snapshot

    /** Null while waiting in the queue. */
    getHandle(): CallHandle | null {
        return this.handle
    }

    /** Waits for a place if there is a queue, enters the room and turns the microphone on. */
    connect(): Promise<void> {
        this.connecting ??= this.open().catch((error: unknown) => {
            this.fail(error, 'connection_failed')
            throw error
        })
        return this.connecting
    }

    /** Stops the clock and the agent. */
    async pause(): Promise<void> {
        await this.setPaused(true)
    }
    async resume(): Promise<void> {
        await this.setPaused(false)
    }

    /** Ends the session for good. */
    async end(): Promise<void> {
        if (this.ticket !== null) {
            return this.leave()
        }
        const { handle } = this
        if (handle === null || this.snapshot.status === 'ended') {
            return
        }
        this.sendControl('end')
        try {
            this.apply(await this.api.end(handle.sessionId, handle.clientToken, true))
        } finally {
            this.finish({ endReason: this.snapshot.endReason ?? 'user_hangup' })
        }
    }

    /** Leaves the room but keeps the session: it can be entered again with getHandle(). */
    async leave(): Promise<void> {
        if (this.closed) {
            return
        }
        const { ticket } = this
        this.ticket = null
        this.set({ status: 'left', queuePosition: null })
        await this.close()
        if (ticket !== null) {
            await this.api.leaveQueue(ticket.id, ticket.token).catch(() => undefined)
        }
    }

    async setMuted(muted: boolean): Promise<void> {
        if (this.room === null) {
            return
        }
        await this.switchMicrophoneOn(this.room, !muted)
        if (muted || !this.snapshot.micBlocked) {
            this.set({ muted })
        }
    }

    /** Call it from a click when `micBlocked` is true. */
    async enableMicrophone(): Promise<void> {
        await this.setMuted(false)
    }

    /** Call it from a click when `audioBlocked` is true. */
    async resumeAudio(): Promise<void> {
        const { room } = this
        if (room === null) {
            return
        }
        // Autoplay may stay blocked until the person touches the page.
        await room.startAudio().catch(() => undefined)
        this.set({ audioBlocked: !room.canPlaybackAudio })
    }

    async setMicrophone(deviceId: string): Promise<void> {
        const before = this.microphoneId
        this.microphoneId = deviceId
        if (this.room === null || deviceId === before) {
            return
        }
        try {
            if (!(await this.room.switchActiveDevice('audioinput', deviceId, deviceId !== 'default'))) {
                throw new Error('the microphone was not switched')
            }
        } catch (error) {
            this.microphoneId = before
            throw error
        }
        if (this.snapshot.micBlocked) {
            await this.enableMicrophone()
        }
    }

    /** For level meters. */
    getRemoteStream(): MediaStream | null {
        return this.remote
    }
    getLocalStream(): MediaStream | null {
        const track = this.room?.localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack
        return track === undefined ? null : new MediaStream([track])
    }

    private async open(): Promise<void> {
        const { start } = this.options
        if ('sessionId' in start) {
            this.handle = start
            this.set({ status: 'connecting' })
            await this.enterAgain(start)
            return
        }
        const ready = start.status === 'ready' ? start : await this.waitInQueue(start)
        if (ready === null) {
            return
        }
        this.handle = { sessionId: ready.session.id, clientToken: ready.client_token }
        this.set({ status: 'connecting', queuePosition: null })
        this.apply(ready.session)
        await this.enter(ready.connection)
    }

    private async waitInQueue(
        waiting: Extract<Started, { status: 'queued' }>,
    ): Promise<Extract<Started, { status: 'ready' }> | null> {
        this.ticket = { id: waiting.queue.id, token: waiting.client_token }
        let { queue } = waiting
        while (true) {
            this.set({ status: 'queued', queuePosition: queue.position })
            await this.sleep(queue.poll_after_seconds * 1000)
            const { ticket } = this
            if (this.closed || ticket === null) {
                return null
            }
            let answer: Started
            try {
                answer = await this.api.poll(ticket.id, ticket.token)
            } catch (error) {
                if (error instanceof VoiceApiError && error.temporary) {
                    continue
                }
                this.ticket = null
                throw error
            }
            if (answer.status === 'ready') {
                this.ticket = null
                if (this.closed) {
                    // The person gave up while the server was letting them in: do not hold the seat.
                    await this.api.end(answer.session.id, answer.client_token, true).catch(() => undefined)
                    return null
                }
                return answer
            }
            this.ticket = { id: answer.queue.id, token: answer.client_token }
            queue = answer.queue
        }
    }

    private async enterAgain(handle: CallHandle): Promise<void> {
        const { session, connection } = await this.api.token(handle.sessionId, handle.clientToken)
        this.apply(session)
        await this.enter(connection)
    }

    private async enter(connection: Connection): Promise<void> {
        if (this.closed) {
            return
        }
        const room = this.options.createRoom?.() ?? new Room({ adaptiveStream: false, dynacast: false })
        this.room = room
        this.listen(room)
        try {
            await room.connect(connection.url, connection.token)
        } catch (error) {
            this.drop(room)
            throw error
        }
        if (this.closed) {
            this.drop(room)
            return
        }
        if (!this.snapshot.muted) {
            await this.switchMicrophoneOn(room, true)
        }
        await this.resumeAudio()
        if (this.room !== room) {
            return
        }
        this.announceAudio(room)
        this.set({ status: 'connected', error: null })
        this.startClock()
    }

    private listen(room: Room): void {
        const mine = (fn: () => void) => () => {
            if (this.room === room && !this.closed) {
                fn()
            }
        }
        room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
            if (track.kind !== Track.Kind.Audio || this.room !== room) {
                return
            }
            track.attach(this.audioElement())
            this.remote = new MediaStream([track.mediaStreamTrack])
            void this.resumeAudio()
        })
        room.on(RoomEvent.DataReceived, (payload, _participant, _kind, topic) => {
            if (this.room === room && (topic === TOPIC_TRANSCRIPT || topic === TOPIC_STATE)) {
                this.receive(payload)
            }
        })
        room.on(
            RoomEvent.Reconnecting,
            mine(() => this.set({ status: 'reconnecting' })),
        )
        room.on(
            RoomEvent.Reconnected,
            mine(() => {
                this.set({ status: 'connected' })
                void this.resumeAudio()
                this.announceAudio(room)
                void this.refresh()
            }),
        )
        // The agent may join after the browser and would have missed the first message.
        room.on(
            RoomEvent.ParticipantConnected,
            mine(() => this.announceAudio(room)),
        )
        room.on(
            RoomEvent.AudioPlaybackStatusChanged,
            mine(() => this.set({ audioBlocked: !room.canPlaybackAudio })),
        )
        room.on(RoomEvent.MediaDevicesError, (error: Error) => {
            if (this.room === room && isMicrophoneError(error)) {
                this.set({ micBlocked: true })
            }
        })
        room.on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
            // connect() reports a join that failed by itself.
            if (this.room !== room || this.closed || this.snapshot.status === 'connecting') {
                return
            }
            if (reason === DisconnectReason.DUPLICATE_IDENTITY) {
                // Another tab took the call over. It goes on there.
                this.fail(new VoiceApiError(409, 'duplicate_connection', 'the call was opened elsewhere'))
                return
            }
            // A lost room does not mean the session is over: the server knows.
            void this.rejoin(room)
        })
    }

    private async rejoin(lost: Room): Promise<void> {
        const { handle } = this
        if (this.rejoining || handle === null) {
            return
        }
        this.rejoining = true
        this.drop(lost)
        this.set({ status: 'reconnecting', agent: 'connecting' })
        const until = Date.now() + (this.options.rejoinForMs ?? 120_000)
        try {
            for (let attempt = 0; !this.closed; attempt++) {
                await this.sleep(REJOIN_DELAYS_MS[Math.min(attempt, REJOIN_DELAYS_MS.length - 1)] ?? 0)
                if (this.closed) {
                    return
                }
                try {
                    await this.enterAgain(handle)
                    return
                } catch (error) {
                    if (error instanceof VoiceApiError && !error.temporary) {
                        await this.refresh()
                        if (!this.closed) {
                            this.fail(error)
                        }
                        return
                    }
                    if (Date.now() >= until) {
                        this.fail(error, 'connection_lost')
                        return
                    }
                }
            }
        } finally {
            this.rejoining = false
        }
    }

    private async setPaused(paused: boolean): Promise<void> {
        const { handle } = this
        if (handle === null || this.closed) {
            return
        }
        // The agent goes quiet at once; the clock is the server's.
        this.sendControl(paused ? 'pause' : 'resume')
        try {
            this.apply(await this.api.pause(handle.sessionId, handle.clientToken, paused))
        } catch (error) {
            // Otherwise the agent would stay silent while the time runs.
            this.sendControl(paused ? 'resume' : 'pause')
            throw error
        }
    }

    private receive(payload: Uint8Array): void {
        let message: unknown
        try {
            message = JSON.parse(new TextDecoder().decode(payload))
        } catch {
            return
        }
        if (!isAgentMessage(message)) {
            return
        }
        if (message.type === 'ended') {
            this.finish({ endReason: message.end_reason, outcome: message.outcome })
            return
        }
        if (this.clock === null) {
            void this.refresh() // the talk has begun: the server now knows when it ends
        }
        if (message.type === 'state') {
            this.set({ agent: message.agent, user: message.user })
            return
        }
        this.set({ turns: withTurn(this.snapshot.turns, message) })
    }

    /** Reads the state of the session from the server. */
    private async refresh(): Promise<void> {
        const { handle } = this
        if (handle === null || this.closed || Date.now() - this.lastRefresh < 1000) {
            return
        }
        this.lastRefresh = Date.now()
        try {
            this.apply(await this.api.session(handle.sessionId, handle.clientToken))
        } catch {
            // The next refresh will tell.
        }
    }

    private apply(session: SessionView): void {
        if (this.closed) {
            return
        }
        if (session.status === 'ended' || session.status === 'failed') {
            this.finish({ endReason: session.end_reason === '' ? null : session.end_reason, outcome: session.outcome })
            return
        }
        const { timing } = session
        this.clock =
            timing.expires_at === null
                ? null
                : { elapsedMs: timing.elapsed_seconds * 1000, remainingMs: timing.remaining_seconds * 1000, at: Date.now() }
        this.set({ paused: timing.paused })
        this.tick()
    }

    private startClock(): void {
        this.ticker ??= setInterval(() => {
            this.tick()
            if (Date.now() - this.lastRefresh >= REFRESH_MS) {
                void this.refresh()
            }
        }, 1000)
    }

    private tick(): void {
        if (this.clock === null) {
            return
        }
        const passed = this.snapshot.paused ? 0 : Date.now() - this.clock.at
        this.set({
            elapsedSeconds: Math.floor((this.clock.elapsedMs + passed) / 1000),
            remainingSeconds: Math.max(Math.ceil((this.clock.remainingMs - passed) / 1000), 0),
        })
    }

    private async switchMicrophoneOn(room: Room, on: boolean): Promise<void> {
        const capture: AudioCaptureOptions = {
            ...(this.microphoneId === 'default' ? {} : { deviceId: this.microphoneId }),
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
        }
        try {
            await room.localParticipant.setMicrophoneEnabled(on, on ? capture : undefined)
            if (on) {
                this.set({ micBlocked: false })
            }
        } catch (error) {
            if (!on || !isMicrophoneError(error)) {
                throw error
            }
            this.set({ micBlocked: true })
        }
    }

    private sendControl(action: 'pause' | 'resume' | 'end'): void {
        this.send(this.room, TOPIC_CONTROL, { type: 'control', action })
    }

    /** An agent that speaks first waits until the person can hear it. */
    private announceAudio(room: Room): void {
        this.send(room, TOPIC_BROWSER_READY, { type: 'audio_ready' })
    }

    private send(room: Room | null, topic: string, message: object): void {
        if (room === null || room.state !== ConnectionState.Connected) {
            return
        }
        const payload = new TextEncoder().encode(JSON.stringify(message))
        room.localParticipant.publishData(payload, { topic, reliable: true }).catch(() => undefined)
    }

    private audioElement(): HTMLAudioElement {
        if (this.audio === null) {
            const element = document.createElement('audio')
            element.autoplay = true
            element.setAttribute('playsinline', 'true')
            element.style.display = 'none'
            document.body.appendChild(element)
            this.audio = element
        }
        return this.audio
    }

    private finish(end: { endReason: EndReason | null; outcome?: string }): void {
        if (this.closed) {
            return
        }
        this.set({ status: 'ended', paused: false, error: null, ...end })
        void this.close()
    }

    private fail(error: unknown, fallback = 'connection_failed'): void {
        if (this.closed) {
            return
        }
        this.set({ status: 'error', error: error instanceof VoiceApiError && error.status !== 0 ? error.code : fallback })
        void this.close()
    }

    private drop(room: Room): void {
        if (this.room === room) {
            this.room = null
            this.remote = null
        }
        void room.disconnect().catch(() => undefined)
    }

    private async close(): Promise<void> {
        this.closed = true
        this.wake?.()
        if (this.ticker !== null) {
            clearInterval(this.ticker)
            this.ticker = null
        }
        const { room } = this
        this.room = null
        this.remote = null
        // Awaited, so that the next call does not meet the ghost of this one in the room.
        await room?.disconnect().catch(() => undefined)
        this.audio?.remove()
        this.audio = null
    }

    private sleep(ms: number): Promise<void> {
        return new Promise((resolve) => {
            const timer = setTimeout(resolve, ms)
            this.wake = () => {
                clearTimeout(timer)
                resolve()
            }
        })
    }

    private set(patch: Partial<CallSnapshot>): void {
        const keys = Object.keys(patch) as (keyof CallSnapshot)[]
        if (keys.every((key) => this.snapshot[key] === patch[key])) {
            return
        }
        this.snapshot = { ...this.snapshot, ...patch }
        for (const listener of [...this.listeners]) {
            listener()
        }
    }
}

function withTurn(turns: readonly Turn[], message: Extract<AgentMessage, { type: 'transcript' }>): readonly Turn[] {
    const turn: Turn = {
        index: message.turn_index,
        speaker: message.speaker,
        text: message.text,
        final: message.is_final,
        offsetMs: message.offset_ms,
    }
    return [...turns.filter((item) => item.index !== turn.index), turn].sort((a, b) => a.index - b.index)
}
