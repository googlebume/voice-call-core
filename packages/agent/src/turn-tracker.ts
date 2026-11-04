import type { WorkerConfig } from './config.js'
import type { VoiceTurnSpeaker } from './contracts.js'
import {
    DEFAULT_DUPLEX_TRANSCRIPT,
    DuplexTranscript,
    type DuplexDelta,
    type DuplexTurnUpdate,
} from './duplex-transcript.js'
import type { HangupRequest } from './early-hangup.js'
import type { EndCallOutcome } from './end-marker.js'
import { stripEndCallMarker } from './end-marker.js'
import { log, truncateText } from './logger.js'
import type { Publisher } from './publisher.js'
import { TURN_REPORT_BACKOFF_MS } from './runtime-constants.js'
import { reportEventWithRetry, type EventRetryOptions } from './session-config.js'

const DUPLEX_TICK_MS = 250

interface UtteranceStart {
    atMs: number
    reported: boolean
}

export class TurnTracker {
    /**
     * Нумерація продовжується, а не починається з нуля: transcript має унікальний індекс на
     * сесію, і джоб після повернення інакше мовчки втратив би весь другий відрізок розмови.
     */
    private nextIndex: number
    private managerDraftIndex: number | null = null
    /** Одноразова позначка: наступна фінальна репліка агента - це реакція на повернення. */
    private resumeReactionPending = false
    private paused = false
    private hangupRequested = false
    /** Last final manager replica - used to let a manager-requested hangup bypass the floor. */
    private lastManagerFinalText = ''
    private readonly speaking = new Set<VoiceTurnSpeaker>()
    // The STT delivers a final well after the words were said, so a speaker can
    // already be into their next utterance by the time the previous one is
    // reported. One slot per speaker used to let that newer start overwrite the
    // pending one, which handed the earlier replica the later timecode and left
    // its audio inside the previous speaker's window. Starts are queued instead
    // and each final takes the oldest one that has not been reported yet.
    private readonly utteranceStarts = new Map<VoiceTurnSpeaker, UtteranceStart[]>()
    /** Who the most recently reported turn belonged to - tells a trailing fragment of the
     * same utterance apart from an unrelated later turn that just never got its own mark. */
    private lastReportedSpeaker: VoiceTurnSpeaker | null = null
    private readonly publisher: Publisher
    private readonly config: WorkerConfig
    private readonly sessionId: string
    private readonly onAgentHangup: (outcome: EndCallOutcome) => HangupRequest | void
    private readonly reportRetry: EventRetryOptions
    private readonly inFlightReports = new Set<Promise<void>>()
    /** GPT-Live only: turns are cut and ordered on the model's own timeline instead. */
    private duplex: DuplexTranscript | null = null
    private duplexTimer: ReturnType<typeof setInterval> | null = null

    constructor(
        publisher: Publisher,
        config: WorkerConfig,
        sessionId: string,
        onAgentHangup: (outcome: EndCallOutcome) => HangupRequest | void = () => 'committed',
        turnIndexBase = 0,
        reportRetry: EventRetryOptions = { backoffMs: TURN_REPORT_BACKOFF_MS },
    ) {
        this.nextIndex = Math.max(0, turnIndexBase)
        this.publisher = publisher
        this.config = config
        this.sessionId = sessionId
        this.onAgentHangup = onAgentHangup
        this.reportRetry = reportRetry
    }

    /**
     * Builds the transcript of a full-duplex model from its timed fragments of both speakers
     * ({@link onDuplexDelta}). The events that drive the live call keep flowing through the usual
     * methods, which then stop publishing turns of their own.
     */
    enableDuplexTranscript(now: () => number = Date.now): void {
        if (this.duplex !== null) {
            return
        }
        this.duplex = new DuplexTranscript({
            ...DEFAULT_DUPLEX_TRANSCRIPT,
            now,
            allocateIndex: () => {
                const index = this.nextIndex
                this.nextIndex += 1
                return index
            },
            publish: (turn) => {
                this.publisher.transcript({
                    turn_index: turn.index,
                    speaker: turn.speaker,
                    text: turn.text,
                    is_final: turn.final,
                })
            },
            report: (turn) => {
                this.reportDuplexTurn(turn)
            },
        })
        this.duplexTimer = setInterval(() => {
            this.duplex?.tick()
        }, DUPLEX_TICK_MS)
        this.duplexTimer.unref()
    }

    onDuplexSessionStarted(): void {
        this.duplex?.onSessionStarted()
    }

    onDuplexDelta(speaker: VoiceTurnSpeaker, delta: DuplexDelta): void {
        if (this.paused) {
            return
        }
        this.duplex?.onDelta(speaker, delta)
    }

    private reportDuplexTurn(turn: DuplexTurnUpdate): void {
        log.debug(`${turn.speaker} transcript`, {
            session_id: this.sessionId,
            turn_index: turn.index,
            text_preview: truncateText(turn.text),
        })
        const text = turn.speaker === 'client' ? stripEndCallMarker(turn.text).text : turn.text
        this.reportTurn(turn.index, turn.speaker, text, this.publisher.offsetAtWallMs(turn.startWallMs))
    }

    async waitForReports(timeoutMs: number): Promise<void> {
        if (this.duplex !== null) {
            this.duplex.flush()
            if (this.duplexTimer !== null) {
                clearInterval(this.duplexTimer)
                this.duplexTimer = null
            }
        }
        if (this.inFlightReports.size === 0) {
            return
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        const timedOut = new Promise<'timeout'>((resolve) => {
            timer = setTimeout(() => {
                resolve('timeout')
            }, timeoutMs)
        })
        const outcome = await Promise.race([
            Promise.allSettled(this.inFlightReports).then(() => 'done' as const),
            timedOut,
        ])
        clearTimeout(timer)
        if (outcome === 'timeout') {
            log.warn('turn reports still in flight, moving on', {
                session_id: this.sessionId,
                pending: this.inFlightReports.size,
            })
        }
    }

    /**
     * Позначити наступну репліку клієнта як реакцію на повернення менеджера. Оркестратор
     * збирає такі репліки, щоб на наступному поверненні агент не сказав те саме.
     */
    markNextAgentTurnAsResumeReaction(): void {
        this.resumeReactionPending = true
    }

    setPaused(paused: boolean): void {
        if (paused && !this.paused) {
            this.discardManagerDraft()
            this.duplex?.closeOpen()
        }
        this.paused = paused
    }

    private discardManagerDraft(): void {
        this.managerDraftIndex = null
        this.speaking.delete('manager')
        this.utteranceStarts.delete('manager')
    }

    isPaused(): boolean {
        return this.paused
    }

    /**
     * Opens an utterance at the moment VAD heard the speaker start. A speaker who
     * never stopped is still inside the same utterance, so the opening timecode
     * stands until they fall silent and start again.
     */
    markSpeechStart(speaker: VoiceTurnSpeaker): void {
        if (this.paused && speaker === 'manager') {
            return
        }
        if (this.speaking.has(speaker)) {
            return
        }
        if (speaker === 'client') {
            this.duplex?.onClientSpeechStart()
        }
        this.speaking.add(speaker)
        this.startsFor(speaker).push({ atMs: this.publisher.currentOffsetMs(), reported: false })
    }

    /**
     * Closes the utterance. The opening is kept on purpose: VAD regularly falls
     * silent before the STT delivers the final text, and that late fragment still
     * belongs to the utterance that just ended.
     */
    markSpeechEnd(speaker: VoiceTurnSpeaker): void {
        this.speaking.delete(speaker)
    }

    private startsFor(speaker: VoiceTurnSpeaker): UtteranceStart[] {
        const existing = this.utteranceStarts.get(speaker)
        if (existing !== undefined) {
            return existing
        }
        const created: UtteranceStart[] = []
        this.utteranceStarts.set(speaker, created)
        return created
    }

    private takeTurnStartMs(speaker: VoiceTurnSpeaker): number {
        const starts = this.startsFor(speaker)
        // Drop an utterance only once a newer one exists: while it is the only one
        // pending, every fragment the STT splits out of it keeps sharing its start.
        while (starts.length > 1 && starts[0]?.reported === true) {
            starts.shift()
        }

        const current = starts[0]
        // A stale mark is still fine to reuse for a trailing fragment of the very same
        // utterance - nothing else has been reported since. It stops being fine the
        // moment a turn from the OTHER speaker was reported in between: at that point it
        // belongs to an earlier, unrelated turn (the provider can deliver a reply's text
        // with no speech-start event of its own - no audio ever played for it), and
        // reusing it would give two different turns the exact same timecode.
        const staleAcrossSpeakers =
            current !== undefined && current.reported && this.lastReportedSpeaker !== speaker
        if (current === undefined || staleAcrossSpeakers) {
            return this.publisher.currentOffsetMs()
        }

        current.reported = true
        return current.atMs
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
        if (this.duplex !== null) {
            if (isFinal) {
                this.lastManagerFinalText = text
            }
            return
        }

        if (this.managerDraftIndex === null) {
            this.managerDraftIndex = this.nextIndex
            this.nextIndex += 1
            // Fallback when no VAD transition was seen: the first transcript chunk
            // is still far closer to the start than the final one.
            const starts = this.startsFor('manager')
            if (starts.length === 0) {
                starts.push({ atMs: this.publisher.currentOffsetMs(), reported: false })
            }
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
            this.lastManagerFinalText = text
            this.reportTurn(turnIndex, 'manager', text)
        }
    }

    /** The manager's most recent finished turn, if any. */
    lastManagerText(): string {
        return this.lastManagerFinalText
    }

    onClientText(text: string): void {
        if (this.isBlank(text)) {
            return
        }

        const { text: cleaned, shouldEnd, outcome } = stripEndCallMarker(text)
        if (this.duplex !== null) {
            // The full-duplex transcript is built from the model's timed fragments instead.
        } else if (!this.isBlank(cleaned)) {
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
            // A hangup below the call's floor is turned down and the call carries on, so the next
            // goodbye has to be heard again - latching the request would silence it forever.
            if (this.onAgentHangup(outcome) === 'deferred') {
                this.hangupRequested = false
            }
        }, 0)
    }

    private reportTurn(turnIndex: number, speaker: VoiceTurnSpeaker, text: string, knownOffsetMs?: number): void {
        const offsetMs = knownOffsetMs ?? this.takeTurnStartMs(speaker)
        this.lastReportedSpeaker = speaker
        const isResumeReaction = speaker === 'client' && this.resumeReactionPending
        if (isResumeReaction) {
            this.resumeReactionPending = false
        }

        const report = reportEventWithRetry(
            this.config,
            this.sessionId,
            {
                event: 'turn',
                occurred_at: new Date().toISOString(),
                turn: {
                    turn_index: turnIndex,
                    speaker,
                    text,
                    offset_ms: offsetMs,
                    is_resume_reaction: isResumeReaction,
                },
            },
            { ...this.reportRetry, retryOnTimeout: true },
        )
            .then((delivery) => {
                if (delivery !== 'delivered') {
                    log.warn('turn report failed', {
                        session_id: this.sessionId,
                        turn_index: turnIndex,
                        delivery,
                    })
                }
            })
            .catch((err: unknown) => {
                log.warn('turn report failed', {
                    session_id: this.sessionId,
                    error: err instanceof Error ? err.message : String(err),
                })
            })
            .finally(() => {
                this.inFlightReports.delete(report)
            })
        this.inFlightReports.add(report)
    }
}
