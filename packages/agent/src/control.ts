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
    durationLimitSeconds: number | null
    onEnded: (reason: VoiceEndReason) => void
}

export class ControlHandler {
    private readonly room: Room
    private readonly session: voice.AgentSession
    private readonly publisher: Publisher
    private readonly tracker: TurnTracker
    private readonly config: WorkerConfig
    private readonly sessionId: string
    private readonly ctx: JobContext
    private readonly durationLimitSeconds: number | null
    private readonly onEnded: (reason: VoiceEndReason) => void
    private attached = false
    private finished = false
    private durationTimer: ReturnType<typeof setTimeout> | null = null
    private pacingTimer: ReturnType<typeof setInterval> | null = null

    constructor(options: ControlHandlerOptions) {
        this.room = options.room
        this.session = options.session
        this.publisher = options.publisher
        this.tracker = options.tracker
        this.config = options.config
        this.sessionId = options.sessionId
        this.ctx = options.ctx
        this.durationLimitSeconds = options.durationLimitSeconds
        this.onEnded = options.onEnded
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
        void reportEvent(this.config, this.sessionId, endedEvent).catch((err: unknown) => {
            log.warn('ended report failed', {
                session_id: this.sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        })
        this.ctx.shutdown(reason)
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

        if (this.durationLimitSeconds !== null && this.durationLimitSeconds > 0) {
            this.durationTimer = setTimeout(() => {
                log.info('duration limit reached', {
                    session_id: this.sessionId,
                    duration_limit_seconds: this.durationLimitSeconds ?? 0,
                })
                this.endSession('timeout', 'timeout')
            }, this.durationLimitSeconds * 1000)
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
    }

    setPacingTimer(timer: ReturnType<typeof setInterval>): void {
        this.pacingTimer = timer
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
