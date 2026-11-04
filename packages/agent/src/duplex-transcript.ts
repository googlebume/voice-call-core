import type { VoiceTurnSpeaker } from './contracts.js'

/**
 * Transcript assembly for a full-duplex model (GPT-Live). Its transcripts arrive in fragments, the
 * manager's well after the words were said, and its reply often starts before the manager's turn
 * is transcribed at all - turns built from arrival order are cut mid-sentence and land out of
 * order. Every fragment of both speakers is stamped with its place on one session timeline, so
 * turns are cut on real pauses in that timeline and numbered in the order they were spoken. The
 * timeline is tied to the recording by the client's replies, whose audible start the call measures
 * exactly. Text is shown live as it arrives; numbers still pending are swapped when an earlier
 * turn turns up.
 */

export interface DuplexDelta {
    text: string
    /** Position on the model's session timeline, in milliseconds. */
    startMs?: number | null
    endMs?: number | null
}

export interface DuplexTurnUpdate {
    index: number
    speaker: VoiceTurnSpeaker
    text: string
    /** Wall-clock moment the turn began. */
    startWallMs: number
    final: boolean
}

export interface DuplexTranscriptOptions {
    now: () => number
    allocateIndex: () => number
    /** Live text of a turn, final or not; a final update is sent once. */
    publish: (turn: DuplexTurnUpdate) => void
    /** A finished turn, in speaking order. */
    report: (turn: DuplexTurnUpdate) => void
    /** A pause on the timeline longer than this starts a new turn of the same speaker. */
    gapMs: number
    /** A turn with no new fragment for this long is complete. */
    idleMs: number
    /** A finished turn waits this long after it began, so a later-transcribed earlier turn can go first. */
    releaseDelayMs: number
    /** How far apart a reply's first fragment and its audible start can be and still be paired. */
    calibrationWindowMs: number
}

export const DEFAULT_DUPLEX_TRANSCRIPT: Pick<
    DuplexTranscriptOptions,
    'gapMs' | 'idleMs' | 'releaseDelayMs' | 'calibrationWindowMs'
> = {
    gapMs: 1_200,
    idleMs: 1_500,
    releaseDelayMs: 2_000,
    calibrationWindowMs: 1_500,
}

interface Segment {
    speaker: VoiceTurnSpeaker
    index: number
    text: string
    startWallMs: number
    /** The start comes from the reply's audible start, not from the timeline estimate. */
    calibrated: boolean
    epoch: number
    startMs?: number
    lastEndMs?: number
    firstArrivalWallMs: number
    lastArrivalWallMs: number
    final: boolean
}

export class DuplexTranscript {
    private readonly options: DuplexTranscriptOptions
    private pending: Segment[] = []
    private readonly open = new Map<VoiceTurnSpeaker, Segment>()
    private epoch = 0
    /** Wall clock minus timeline, measured on the latest reply whose audible start is known. */
    private timelineOffsetMs: number | null = null
    /** Until then: a fragment cannot arrive before its speech ended, so arrivals bound the offset. */
    private arrivalBoundMs: number | null = null
    /** An audible reply start not yet matched with the fragment that opens its turn. */
    private unmatchedSpeechStartWallMs: number | null = null

    constructor(options: DuplexTranscriptOptions) {
        this.options = options
    }

    /** A new provider session restarts the timeline at zero. */
    onSessionStarted(): void {
        this.epoch += 1
        this.timelineOffsetMs = null
        this.arrivalBoundMs = null
        this.unmatchedSpeechStartWallMs = null
        this.closeOpen()
    }

    /**
     * The client's audio began playing - a moment the call measures exactly. Paired with the
     * timeline position of the same reply, it ties the model's timeline to the wall clock.
     */
    onClientSpeechStart(): void {
        const now = this.options.now()
        const opened = this.open.get('client')
        if (
            opened !== undefined &&
            !opened.calibrated &&
            opened.epoch === this.epoch &&
            now - opened.firstArrivalWallMs <= this.options.calibrationWindowMs
        ) {
            this.calibrate(opened, now)
            return
        }
        this.unmatchedSpeechStartWallMs = now
    }

    onDelta(speaker: VoiceTurnSpeaker, delta: DuplexDelta): void {
        if (delta.text === '') {
            return
        }
        const now = this.options.now()
        const startMs = delta.startMs ?? undefined
        const endMs = delta.endMs ?? startMs
        if (endMs !== undefined) {
            const bound = now - endMs
            this.arrivalBoundMs = this.arrivalBoundMs === null ? bound : Math.min(this.arrivalBoundMs, bound)
        }
        const current = this.open.get(speaker)
        const continues =
            current !== undefined &&
            current.epoch === this.epoch &&
            (startMs === undefined || current.lastEndMs === undefined
                ? now - current.lastArrivalWallMs <= this.options.idleMs
                : startMs - current.lastEndMs <= this.options.gapMs)

        if (current !== undefined && continues) {
            current.text += delta.text
            current.lastArrivalWallMs = now
            if (endMs !== undefined) {
                current.lastEndMs = Math.max(current.lastEndMs ?? endMs, endMs)
            }
            this.options.publish(this.update(current))
            return
        }

        this.closeOpen(speaker)
        const segment: Segment = {
            speaker,
            index: this.options.allocateIndex(),
            text: delta.text,
            startWallMs: this.estimateWall(startMs, now),
            calibrated: false,
            epoch: this.epoch,
            firstArrivalWallMs: now,
            lastArrivalWallMs: now,
            final: false,
            ...(startMs === undefined ? {} : { startMs }),
            ...(endMs === undefined ? {} : { lastEndMs: endMs }),
        }
        this.pending.push(segment)
        this.open.set(speaker, segment)
        const speechStart = this.unmatchedSpeechStartWallMs
        if (
            speaker === 'client' &&
            speechStart !== null &&
            now - speechStart <= this.options.calibrationWindowMs
        ) {
            this.calibrate(segment, speechStart)
        }
        this.options.publish(this.update(segment))
        this.renumber()
        this.release()
    }

    /** Ends the open turn of a speaker (both when none is named), e.g. when the call is paused. */
    closeOpen(speaker?: VoiceTurnSpeaker): void {
        for (const [owner, segment] of this.open) {
            if (speaker === undefined || owner === speaker) {
                segment.final = true
                this.open.delete(owner)
            }
        }
    }

    tick(): void {
        const now = this.options.now()
        for (const [speaker, segment] of this.open) {
            if (now - segment.lastArrivalWallMs >= this.options.idleMs) {
                this.closeOpen(speaker)
            }
        }
        this.release()
    }

    /** Releases everything still held, in speaking order; for the end of the call. */
    flush(): void {
        this.closeOpen()
        this.release(true)
    }

    private estimateWall(startMs: number | undefined, now: number): number {
        if (startMs === undefined) {
            return now
        }
        const offset = this.timelineOffsetMs ?? this.arrivalBoundMs
        return offset === null ? now : offset + startMs
    }

    private calibrate(segment: Segment, speechStartWallMs: number): void {
        this.unmatchedSpeechStartWallMs = null
        segment.startWallMs = speechStartWallMs
        segment.calibrated = true
        if (segment.startMs === undefined) {
            return
        }
        this.timelineOffsetMs = speechStartWallMs - segment.startMs
        for (const other of this.pending) {
            if (!other.calibrated && other.epoch === this.epoch && other.startMs !== undefined) {
                other.startWallMs = this.timelineOffsetMs + other.startMs
            }
        }
        this.renumber()
    }

    private update(segment: Segment): DuplexTurnUpdate {
        return {
            index: segment.index,
            speaker: segment.speaker,
            text: segment.text.trim(),
            startWallMs: segment.startWallMs,
            final: false,
        }
    }

    /** Pending turns keep their set of numbers, handed out again in speaking order. */
    private renumber(): void {
        this.pending.sort((left, right) => left.startWallMs - right.startWallMs)
        const indices = this.pending.map((segment) => segment.index).sort((left, right) => left - right)
        this.pending.forEach((segment, position) => {
            const index = indices[position]!
            if (segment.index !== index) {
                segment.index = index
                this.options.publish(this.update(segment))
            }
        })
    }

    private release(force = false): void {
        const now = this.options.now()
        while (this.pending.length > 0) {
            const first = this.pending[0]!
            const settling = now - first.firstArrivalWallMs < this.options.releaseDelayMs
            if (!force && (!first.final || settling)) {
                return
            }
            this.pending.shift()
            if (this.open.get(first.speaker) === first) {
                this.open.delete(first.speaker)
            }
            const finished = { ...this.update(first), final: true }
            if (finished.text !== '') {
                this.options.publish(finished)
                this.options.report(finished)
            }
        }
    }
}
