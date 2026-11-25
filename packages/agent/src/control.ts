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
import { MANAGER_LEFT_REPORT_BACKOFF_MS, TURN_REPORT_FLUSH_TIMEOUT_MS } from './runtime-constants.js'
import { reportEvent, reportEventWithRetry, type EventRetryOptions } from './session-config.js'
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
    onEnded: (reason: VoiceEndReason) => void
    onBeforeEnded?: () => Promise<void>
    /**
     * Менеджер не повернувся у відведене вікно. Сесія при цьому не завершується - вона
     * лишається живою до свого дедлайну, - тому джоб просто відпускає її.
     */
    onDetached: () => void
    onPauseChanged?: (paused: boolean) => void
    managerLeftRetry?: EventRetryOptions
    acceptsControl?: boolean
    /** Phone only: drops the line before any report, so the callee never waits on the reports. */
    hangUpLine?: (reason: VoiceEndReason) => Promise<void>
    turnFlushTimeoutMs?: number
}

export class ControlHandler {
    private readonly room: Room
    private readonly session: voice.AgentSession
    private readonly publisher: Publisher
    private readonly tracker: TurnTracker
    private readonly config: WorkerConfig
    private readonly sessionId: string
    private readonly ctx: JobContext
    private readonly onEnded: (reason: VoiceEndReason) => void
    private readonly onBeforeEnded: (() => Promise<void>) | null
    private readonly onDetached: () => void
    private readonly onPauseChanged: ((paused: boolean) => void) | null
    private readonly managerLeftRetry: EventRetryOptions
    private readonly acceptsControl: boolean
    private readonly hangUpLine: ((reason: VoiceEndReason) => Promise<void>) | null
    private readonly turnFlushTimeoutMs: number
    private attached = false
    private finished = false
    private endReport: Promise<unknown> = Promise.resolve()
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
        this.onEnded = options.onEnded
        this.onBeforeEnded = options.onBeforeEnded ?? null
        this.onDetached = options.onDetached
        this.onPauseChanged = options.onPauseChanged ?? null
        this.managerLeftRetry = options.managerLeftRetry ?? { backoffMs: MANAGER_LEFT_REPORT_BACKOFF_MS }
        this.acceptsControl = options.acceptsControl ?? true
        this.hangUpLine = options.hangUpLine ?? null
        this.turnFlushTimeoutMs = options.turnFlushTimeoutMs ?? TURN_REPORT_FLUSH_TIMEOUT_MS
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
        const hangUp =
            this.hangUpLine === null
                ? Promise.resolve()
                : this.hangUpLine(reason).catch((err: unknown) => {
                      log.warn('phone line hang-up failed', {
                          session_id: this.sessionId,
                          error: err instanceof Error ? err.message : String(err),
                      })
                  })
        this.endReport = hangUp
            .then(() =>
                Promise.all([
                    beforeEnded().catch((err: unknown) => {
                        log.warn('pre-ended hook failed', {
                            session_id: this.sessionId,
                            error: err instanceof Error ? err.message : String(err),
                        })
                    }),
                    this.tracker.waitForReports(this.turnFlushTimeoutMs),
                ]),
            )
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

    waitForEndReport(): Promise<unknown> {
        return this.endReport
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
        const occurredAt = new Date().toISOString()
        void this.tracker
            .waitForReports(TURN_REPORT_FLUSH_TIMEOUT_MS)
            .then(() =>
                reportEventWithRetry(
                    this.config,
                    this.sessionId,
                    { event: 'manager_left', occurred_at: occurredAt },
                    this.managerLeftRetry,
                ),
            )
            .then((delivery) => {
                if (delivery !== 'delivered') {
                    log.warn('manager_left report failed', { session_id: this.sessionId, delivery })
                }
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
        if (this.attached || !this.acceptsControl) {
            return
        }
        this.attached = true

        this.room.on(
            RoomEvent.DataReceived,
            (payload: Uint8Array, _participant, _kind, topic?: string) => {
                this.onData(payload, topic)
            },
        )
    }

    clearDurationTimer(): void {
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
            this.onPauseChanged?.(true)
            this.publisher.state({ paused: true, agent: 'listening' })
            return
        }

        if (action === 'resume') {
            this.tracker.setPaused(false)
            this.onPauseChanged?.(false)
            this.publisher.state({ paused: false })
            return
        }

        if (action === 'end') {
            this.endSession('user_hangup')
        }
    }
}
