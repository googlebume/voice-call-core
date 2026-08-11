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
    // A turn is reported once its text is final - by then the speaker has already
    // stopped talking. Stamping "now" would put the timecode at the end of the
    // reply, so the start is captured when the speech begins and consumed here.
    private readonly speechStartMs = new Map<VoiceTurnSpeaker, number>()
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

    /**
     * Marks the moment a speaker started talking. Only the first mark of an
     * unreported turn counts, so a reply split into several VAD segments keeps
     * the timecode of its opening word.
     */
    markSpeechStart(speaker: VoiceTurnSpeaker): void {
        if (this.paused && speaker === 'manager') {
            return
        }
        if (this.speechStartMs.has(speaker)) {
            return
        }
        this.speechStartMs.set(speaker, this.publisher.currentOffsetMs())
    }

    private takeSpeechStart(speaker: VoiceTurnSpeaker): number {
        const started = this.speechStartMs.get(speaker)
        this.speechStartMs.delete(speaker)
        // No mark means the text arrived before the audio did (the agent is a
        // typical case), and "now" is then the start of the reply.
        return started ?? this.publisher.currentOffsetMs()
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
            // Fallback when no VAD transition was seen: the first transcript chunk
            // is still far closer to the start than the final one.
            this.markSpeechStart('manager')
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
                offset_ms: this.takeSpeechStart(speaker),
            },
        }).catch((err: unknown) => {
            log.warn('turn report failed', {
                session_id: this.sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        })
    }
}
