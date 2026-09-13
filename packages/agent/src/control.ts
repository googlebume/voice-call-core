import { voice, type JobContext } from '@livekit/agents'
import { RoomEvent, type Room } from '@livekit/rtc-node'
import type { WorkerConfig } from './config.js'
import {
    VOICE_TOPIC_CONTROL,
    isVoiceControlMessage,
    type VoiceControlAction,
    type VoiceEndReason,
    type VoiceSessionOutcome,
} from './contracts.js'
import { log } from './logger.js'
import type { Publisher } from './publisher.js'
import { reportEvent } from './session-config.js'
import type { TurnTracker } from './turn-tracker.js'

const decoder = new TextDecoder()

export interface ControlHandlerOptions {
    room: Room
    session: voice.AgentSession
    publisher: Publisher
    tracker: TurnTracker
    config: WorkerConfig
    sessionId: string
    ctx: JobContext
    /**
     * Absolute ceiling for the call, not its planned length: a course call is meant to run past
     * the plan while the client lands it, and only this backstop may cut the audio.
     */
    hardStopSeconds: number | null
    onEnded: (reason: VoiceEndReason) => void
    onBeforeEnded?: () => Promise<void>
    /**
     * Менеджер не повернувся у відведене вікно. Сесія при цьому не завершується - вона
     * лишається живою до свого дедлайну, - тому джоб просто відпускає її.
     */
    onDetached: () => void
    /**
     * The hard stop is an absolute ceiling, not permission to chop the client's reply mid-word:
     * resolves once the client has gone quiet (or a bounded wait gives up on a stuck state).
     */
    waitForClientSilence: (onTimeout?: () => void) => Promise<void>
}

export class ControlHandler {
    private readonly room: Room
    private readonly session: voice.AgentSession
    private readonly publisher: Publisher
    private readonly tracker: TurnTracker
    private readonly config: WorkerConfig
    private readonly sessionId: string
    private readonly ctx: JobContext
    private readonly hardStopSeconds: number | null
    private readonly onEnded: (reason: VoiceEndReason) => void
    private readonly onBeforeEnded: (() => Promise<void>) | null
    private readonly onDetached: () => void
    private readonly waitForClientSilence: (onTimeout?: () => void) => Promise<void>
    private attached = false
    private finished = false
    private durationTimer: ReturnType<typeof setTimeout> | null = null
    private pacingTimer: ReturnType<typeof setInterval> | null = null
    private closingTimer: ReturnType<typeof setInterval> | null = null

    constructor(options: ControlHandlerOptions) {
        this.room = options.room
        this.session = options.session
        this.publisher = options.publisher
        this.tracker = options.tracker
        this.config = options.config
        this.sessionId = options.sessionId
        this.ctx = options.ctx
        this.hardStopSeconds = options.hardStopSeconds
        this.onEnded = options.onEnded
        this.onBeforeEnded = options.onBeforeEnded ?? null
        this.onDetached = options.onDetached
        this.waitForClientSilence = options.waitForClientSilence
    }

    /** Full end flow: publish ended, report backend, leave the LiveKit job. */
    endSession(reason: VoiceEndReason, outcome: VoiceSessionOutcome = ''): void {
        if (this.finished) {
            return
        }
        this.finished = true
        this.clearDurationTimer()

        log.info('ending session', { session_id: this.sessionId, end_reason: reason, outcome })

        this.publisher.ended(reason, outcome)
        this.onEnded(reason)
        const endedEvent: {
            event: 'ended'
            occurred_at: string
            end_reason: VoiceEndReason
            outcome?: VoiceSessionOutcome
        } = {
            event: 'ended',
            occurred_at: new Date().toISOString(),
            end_reason: reason,
        }
        if (outcome !== '') {
            endedEvent.outcome = outcome
        }
        const beforeEnded = this.onBeforeEnded ?? (() => Promise.resolve())
        void beforeEnded()
            .catch((err: unknown) => {
                log.warn('pre-ended hook failed', {
                    session_id: this.sessionId,
                    error: err instanceof Error ? err.message : String(err),
                })
            })
            .then(() =>
                reportEvent(this.config, this.sessionId, endedEvent).catch((err: unknown) => {
                    log.warn('ended report failed', {
                        session_id: this.sessionId,
                        error: err instanceof Error ? err.message : String(err),
                    })
                }),
            )
            .finally(() => {
                this.ctx.shutdown(reason)
            })
    }

    /**
     * Відпустити розмову, не закриваючи її. Раніше відсутність менеджера означала кінець
     * дзвінка; тепер це лише кінець цього під'єднання: рядок сесії живе далі, і до неї можна
     * повернутись. Тому - жодного `ended` ні в канал, ні на бекенд.
     */
    detachSession(): void {
        if (this.finished) {
            return
        }
        this.finished = true
        this.clearDurationTimer()

        log.info('detaching from the session, it stays open for a return', {
            session_id: this.sessionId,
        })

        this.onDetached()
        void reportEvent(this.config, this.sessionId, {
            event: 'manager_left',
            occurred_at: new Date().toISOString(),
        })
            .catch((err: unknown) => {
                log.warn('manager_left report failed', {
                    session_id: this.sessionId,
                    error: err instanceof Error ? err.message : String(err),
                })
            })
            .finally(() => {
                this.ctx.shutdown('manager_left')
            })
    }

    attach(): void {
        if (this.attached) {
            return
        }
        this.attached = true

        this.room.on(
            RoomEvent.DataReceived,
            (payload: Uint8Array, _participant, _kind, topic?: string) => {
                this.onData(payload, topic)
            },
        )

        if (this.hardStopSeconds !== null && this.hardStopSeconds > 0) {
            this.durationTimer = setTimeout(() => {
                log.info('hard stop reached', {
                    session_id: this.sessionId,
                    hard_stop_seconds: this.hardStopSeconds ?? 0,
                })
                void this.waitForClientSilence(() => {
                    log.warn('client still speaking at the hard stop deadline, ending anyway', {
                        session_id: this.sessionId,
                    })
                }).then(() => {
                    this.endSession('timeout', 'timeout')
                })
            }, this.hardStopSeconds * 1000)
        }
    }

    clearDurationTimer(): void {
        if (this.durationTimer !== null) {
            clearTimeout(this.durationTimer)
            this.durationTimer = null
        }
        if (this.pacingTimer !== null) {
            clearInterval(this.pacingTimer)
            this.pacingTimer = null
        }
        if (this.closingTimer !== null) {
            clearInterval(this.closingTimer)
            this.closingTimer = null
        }
    }

    setPacingTimer(timer: ReturnType<typeof setInterval>): void {
        this.pacingTimer = timer
    }

    setClosingTimer(timer: ReturnType<typeof setInterval>): void {
        this.closingTimer = timer
    }

    private onData(payload: Uint8Array, topic: string | undefined): void {
        if (topic !== VOICE_TOPIC_CONTROL) {
            return
        }

        let parsed: unknown
        try {
            parsed = JSON.parse(decoder.decode(payload)) as unknown
        } catch {
            log.warn('control payload is not JSON', { session_id: this.sessionId })
            return
        }

        if (!isVoiceControlMessage(parsed)) {
            const type =
                typeof parsed === 'object' && parsed !== null
                    ? (parsed as Record<string, unknown>)['type']
                    : undefined
            log.warn('unknown or invalid control message', {
                session_id: this.sessionId,
                type: typeof type === 'string' ? type : 'unknown',
            })
            return
        }

        this.handle(parsed.action)
    }

    private handle(action: VoiceControlAction): void {
        log.info('control action', { session_id: this.sessionId, action })

        if (action === 'pause') {
            this.session.interrupt()
            this.tracker.setPaused(true)
            this.publisher.state({ paused: true, agent: 'listening' })
            return
        }

        if (action === 'resume') {
            this.tracker.setPaused(false)
            this.publisher.state({ paused: false })
            return
        }

        if (action === 'end') {
            this.endSession('user_hangup')
        }
    }
}
