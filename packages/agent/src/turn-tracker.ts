import type { WorkerConfig } from './config.js'
import type { VoiceTurnSpeaker } from './contracts.js'
import type { EndCallOutcome } from './end-marker.js'
import { stripEndCallMarker } from './end-marker.js'
import { log, truncateText } from './logger.js'
import type { Publisher } from './publisher.js'
import { reportEvent } from './session-config.js'

export class TurnTracker {
    private nextIndex = 0
    private managerDraftIndex: number | null = null
    private paused = false
    private hangupRequested = false
    private readonly publisher: Publisher
    private readonly config: WorkerConfig
    private readonly sessionId: string
    private readonly onAgentHangup: (outcome: EndCallOutcome) => void

    constructor(
        publisher: Publisher,
        config: WorkerConfig,
        sessionId: string,
        onAgentHangup: (outcome: EndCallOutcome) => void = () => undefined,
    ) {
        this.publisher = publisher
        this.config = config
        this.sessionId = sessionId
        this.onAgentHangup = onAgentHangup
    }

    setPaused(paused: boolean): void {
        this.paused = paused
    }

    isPaused(): boolean {
        return this.paused
    }

    private isBlank(text: string): boolean {
        return text.trim() === ''
    }

    onManagerText(text: string, isFinal: boolean): void {
        if (this.paused) {
            return
        }
        if (this.isBlank(text)) {
            return
        }

        if (this.managerDraftIndex === null) {
            this.managerDraftIndex = this.nextIndex
            this.nextIndex += 1
        }

        const turnIndex = this.managerDraftIndex
        this.publisher.transcript({
            turn_index: turnIndex,
            speaker: 'manager',
            text,
            is_final: isFinal,
        })

        log.debug('manager transcript', {
            session_id: this.sessionId,
            turn_index: turnIndex,
            is_final: isFinal,
            text_preview: truncateText(text),
        })

        if (isFinal) {
            this.managerDraftIndex = null
            this.reportTurn(turnIndex, 'manager', text)
        }
    }

    onClientText(text: string): void {
        if (this.isBlank(text)) {
            return
        }

        const { text: cleaned, shouldEnd, outcome } = stripEndCallMarker(text)
        if (!this.isBlank(cleaned)) {
            const turnIndex = this.nextIndex
            this.nextIndex += 1

            this.publisher.transcript({
                turn_index: turnIndex,
                speaker: 'client',
                text: cleaned,
                is_final: true,
            })

            log.debug('client transcript', {
                session_id: this.sessionId,
                turn_index: turnIndex,
                text_preview: truncateText(cleaned),
            })

            this.reportTurn(turnIndex, 'client', cleaned)
        } else if (shouldEnd) {
            log.info('client end marker without spoken text', { session_id: this.sessionId })
        }

        if (shouldEnd) {
            this.requestAgentHangup(outcome)
        }
    }

    private requestAgentHangup(outcome: EndCallOutcome): void {
        if (this.hangupRequested) {
            return
        }
        this.hangupRequested = true
        log.info('agent hangup marker detected', { session_id: this.sessionId, outcome })
        setTimeout(() => {
            this.onAgentHangup(outcome)
        }, 0)
    }

    private reportTurn(turnIndex: number, speaker: VoiceTurnSpeaker, text: string): void {
        void reportEvent(this.config, this.sessionId, {
            event: 'turn',
            occurred_at: new Date().toISOString(),
            turn: {
                turn_index: turnIndex,
                speaker,
                text,
                offset_ms: this.publisher.currentOffsetMs(),
            },
        }).catch((err: unknown) => {
            log.warn('turn report failed', {
                session_id: this.sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        })
    }
}
