import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { ConnectionState, DisconnectReason, RoomEvent, type Room } from 'livekit-client'
import type { SessionView, Started, Timing } from './contracts.js'
import { VoiceCall, type VoiceCallOptions } from './voice-call.js'

const timing: Timing = {
    expires_at: null,
    elapsed_seconds: 0,
    remaining_seconds: 600,
    paused: false,
    abandoned: false,
    resume_count: 0,
    resumes_left: 5,
}
const session = (patch: Partial<SessionView> = {}): SessionView => ({
    id: 's1',
    status: 'active',
    end_reason: '',
    outcome: '',
    duration_limit_seconds: 600,
    timing,
    ...patch,
})
const connection = { url: 'ws://x', token: 't', room: 'r', identity: 'i', expires_at: '' }
const ready: Started = { status: 'ready', session: session(), connection, client_token: 'c1' }

class FakeRoom {
    state = ConnectionState.Disconnected
    canPlaybackAudio = true
    connectError: Error | null = null
    micError: unknown = null
    left = false
    sent: { topic: string; body: unknown }[] = []
    private handlers = new Map<string, ((...args: unknown[]) => void)[]>()
    localParticipant = {
        setMicrophoneEnabled: async (on: boolean) => {
            if (on && this.micError !== null) {
                throw this.micError
            }
        },
        publishData: async (payload: Uint8Array, options: { topic: string }) => {
            this.sent.push({ topic: options.topic, body: JSON.parse(new TextDecoder().decode(payload)) })
        },
        getTrackPublication: () => undefined,
    }
    on(event: string, handler: (...args: unknown[]) => void) {
        this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler])
        return this
    }
    emit(event: string, ...args: unknown[]) {
        for (const handler of this.handlers.get(event) ?? []) {
            handler(...args)
        }
    }
    say(topic: string, body: unknown) {
        this.emit(RoomEvent.DataReceived, new TextEncoder().encode(JSON.stringify(body)), undefined, undefined, topic)
    }
    async connect() {
        if (this.connectError !== null) {
            throw this.connectError
        }
        this.state = ConnectionState.Connected
    }
    async disconnect() {
        this.left = true
        this.state = ConnectionState.Disconnected
    }
    async startAudio() {}
}

type Answer = [status: number, body: unknown] | 'offline'
const calls: VoiceCall[] = []

function setup(answers: Record<string, Answer[]>, options: Partial<VoiceCallOptions> = {}) {
    const rooms: FakeRoom[] = []
    const requests: string[] = []
    const send = (async (url: string, init: RequestInit) => {
        const key = `${init.method} ${url.replace('https://voice.test/v1/client/', '')}`
        requests.push(key)
        const list = answers[key]
        const answer = list !== undefined && list.length > 1 ? list.shift() : list?.[0]
        if (answer === undefined || answer === 'offline') {
            throw new TypeError(`offline: ${key}`)
        }
        return new Response(answer[1] === null ? null : JSON.stringify(answer[1]), { status: answer[0] })
    }) as unknown as typeof fetch
    const call = new VoiceCall({
        baseUrl: 'https://voice.test/',
        start: ready,
        fetch: send,
        createRoom: () => {
            const room = new FakeRoom()
            rooms.push(room)
            return room as unknown as Room
        },
        ...options,
    })
    calls.push(call)
    return { call, rooms, requests, room: () => rooms.at(-1) as FakeRoom }
}

async function until(check: () => boolean) {
    for (let i = 0; i < 300; i++) {
        if (check()) {
            return
        }
        await Bun.sleep(10)
    }
    throw new Error('it did not happen')
}

const gone: Answer = [410, { error: { code: 'session_ended', message: 'over' } }]

beforeAll(() => {
    Object.assign(globalThis, { document: { createElement: () => ({}), body: { appendChild() {} } } })
})
afterEach(async () => {
    await Promise.all(calls.splice(0).map((call) => call.leave()))
})

describe('VoiceCall', () => {
    test('enters the room and tells the agent it can speak', async () => {
        const { call, room } = setup({})
        await Promise.all([call.connect(), call.connect()])
        expect(call.getSnapshot().status).toBe('connected')
        expect(call.getHandle()).toEqual({ sessionId: 's1', clientToken: 'c1' })
        expect(room().sent).toEqual([{ topic: 'voice.browser-ready', body: { type: 'audio_ready' } }])
        room().emit(RoomEvent.ParticipantConnected)
        expect(room().sent).toHaveLength(2)
    })

    test('collects the transcript in order and shows the server clock', async () => {
        const started = session({ timing: { ...timing, expires_at: '2026-01-01T00:00:00Z', elapsed_seconds: 30, remaining_seconds: 570 } })
        const { call, room } = setup({ 'GET sessions/s1': [[200, started]] })
        await call.connect()
        const say = (turn_index: number, text: string, is_final = true) =>
            room().say('voice.transcript', { type: 'transcript', turn_index, speaker: 'agent', text, is_final, offset_ms: 0 })
        say(1, 'second')
        say(0, 'fir', false)
        say(0, 'first')
        room().say('voice.control', { type: 'ended', end_reason: 'error', outcome: '' })
        expect(call.getSnapshot().turns.map((turn) => turn.text)).toEqual(['first', 'second'])
        await until(() => call.getSnapshot().remainingSeconds !== null)
        expect(call.getSnapshot().remainingSeconds).toBe(570)
        expect(call.getSnapshot().elapsedSeconds).toBe(30)
    })

    test('ends when the agent hangs up', async () => {
        const { call, room } = setup({})
        await call.connect()
        room().say('voice.state', { type: 'ended', end_reason: 'agent_hangup', outcome: 'refused' })
        expect(call.getSnapshot()).toMatchObject({ status: 'ended', endReason: 'agent_hangup', outcome: 'refused' })
        expect(room().left).toBe(true)
    })

    test('no microphone does not end the call', async () => {
        const { call, room, rooms } = setup(
            {},
            {
                createRoom: () => {
                    const fake = new FakeRoom()
                    fake.micError = new DOMException('no', 'NotAllowedError')
                    rooms.push(fake)
                    return fake as unknown as Room
                },
            },
        )
        await call.connect()
        expect(call.getSnapshot()).toMatchObject({ status: 'connected', micBlocked: true })
        room().micError = null
        await call.enableMicrophone()
        expect(call.getSnapshot()).toMatchObject({ micBlocked: false, muted: false })
    })

    test('returns to a dropped room through outages', async () => {
        const { call, room, rooms, requests } = setup({
            'POST sessions/s1/token': ['offline', [200, { session: session(), connection }]],
        })
        await call.connect()
        room().emit(RoomEvent.Disconnected, DisconnectReason.UNKNOWN_REASON)
        expect(call.getSnapshot().status).toBe('reconnecting')
        await until(() => call.getSnapshot().status === 'connected')
        expect(rooms).toHaveLength(2)
        expect(requests.filter((item) => item.startsWith('POST'))).toHaveLength(2)
    })

    test('learns from the server that the session is over', async () => {
        const { call, room } = setup({
            'POST sessions/s1/token': [gone],
            'GET sessions/s1': [[200, session({ status: 'ended', end_reason: 'timeout', outcome: 'timeout' })]],
        })
        await call.connect()
        room().emit(RoomEvent.Disconnected, DisconnectReason.ROOM_DELETED)
        await until(() => call.getSnapshot().status === 'ended')
        expect(call.getSnapshot().endReason).toBe('timeout')
    })

    test('gives up on a room that never comes back', async () => {
        const { call, room } = setup({ 'POST sessions/s1/token': ['offline'] }, { rejoinForMs: 0 })
        await call.connect()
        room().emit(RoomEvent.Disconnected)
        await until(() => call.getSnapshot().status === 'error')
        expect(call.getSnapshot().error).toBe('connection_lost')
    })

    test('does not fight another tab for the call', async () => {
        const { call, room, requests } = setup({})
        await call.connect()
        room().emit(RoomEvent.Disconnected, DisconnectReason.DUPLICATE_IDENTITY)
        expect(call.getSnapshot()).toMatchObject({ status: 'error', error: 'duplicate_connection' })
        await Bun.sleep(600)
        expect(requests).toEqual([])
    })

    test('pause goes to the agent and to the server, and is taken back on a failure', async () => {
        const paused = session({ status: 'paused', timing: { ...timing, paused: true } })
        const { call, room } = setup({ 'POST sessions/s1/pause': [[200, paused], 'offline'] })
        await call.connect()
        await call.pause()
        expect(call.getSnapshot().paused).toBe(true)
        await expect(call.resume()).rejects.toThrow()
        expect(call.getSnapshot().paused).toBe(true)
        const control = room().sent.filter((item) => item.topic === 'voice.control')
        expect(control.map((item) => (item.body as { action: string }).action)).toEqual(['pause', 'resume', 'pause'])
    })

    test('hanging up works even without the server', async () => {
        const { call, room } = setup({ 'POST sessions/s1/end': ['offline'] })
        await call.connect()
        await expect(call.end()).rejects.toThrow()
        expect(call.getSnapshot()).toMatchObject({ status: 'ended', endReason: 'user_hangup' })
        expect(room().left).toBe(true)
    })

    const queue = (position: number): Started => ({
        status: 'queued',
        queue: { id: 'q1', position, poll_after_seconds: 0.02 },
        client_token: 'cq',
    })

    test('waits in the queue and then enters', async () => {
        const positions: (number | null)[] = []
        const { call } = setup({ 'GET queue/q1': [[202, queue(1)], 'offline', [201, ready]] }, { start: queue(2) })
        call.subscribe(() => positions.push(call.getSnapshot().queuePosition))
        await call.connect()
        expect(call.getSnapshot().status).toBe('connected')
        expect(positions.slice(0, 3)).toEqual([2, 1, null])
    })

    test('leaving the queue gives the place back', async () => {
        const { call, requests } = setup({ 'DELETE queue/q1': [[204, null]] }, { start: { ...queue(2), queue: { id: 'q1', position: 2, poll_after_seconds: 60 } } as Started })
        const connected = call.connect()
        await until(() => call.getSnapshot().status === 'queued')
        await call.end()
        await connected
        expect(requests).toEqual(['DELETE queue/q1'])
        expect(call.getSnapshot().status).toBe('left')
    })

    test('returns after a page reload', async () => {
        const { call } = setup(
            { 'POST sessions/s1/token': [[200, { session: session(), connection }]] },
            { start: { sessionId: 's1', clientToken: 'c1' } },
        )
        await call.connect()
        expect(call.getSnapshot().status).toBe('connected')
    })

    test('a failed join is an error with a code', async () => {
        const { call } = setup({ 'POST sessions/s1/token': [gone] }, { start: { sessionId: 's1', clientToken: 'c1' } })
        await expect(call.connect()).rejects.toThrow()
        expect(call.getSnapshot()).toMatchObject({ status: 'error', error: 'session_ended' })
    })
})
