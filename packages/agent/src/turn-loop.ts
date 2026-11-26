/**
 * Gemini Live can fall into a loop inside one turn: after a farewell it says the same sentence
 * again and again until the callee hangs up. The reply-level RepetitionGuard only sees a turn once
 * it has finished playing, which is too late for that. This detector reads the transcript of the
 * turn while it streams and reports a loop as soon as a new sentence starts the same way as a
 * sentence already said in this turn.
 */

/** Words of a new sentence that must match an earlier sentence of the turn. */
export const TURN_LOOP_PREFIX_WORDS = 4

function words(text: string): string[] {
    return text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((word) => word.length > 0)
}

export class TurnLoopDetector {
    private readonly completed: string[][] = []
    private current = ''
    private looped = false

    constructor(private readonly prefixWords = TURN_LOOP_PREFIX_WORDS) {}

    /** Feeds the next transcript chunk of the turn. Returns true once, when a loop starts. */
    push(chunk: string): boolean {
        if (this.looped) {
            return false
        }
        this.current += chunk
        let boundary = this.current.search(/[.!?…]/u)
        while (boundary >= 0) {
            const sentence = words(this.current.slice(0, boundary + 1))
            this.current = this.current.slice(boundary + 1)
            if (this.repeats(sentence)) {
                this.looped = true
                return true
            }
            if (sentence.length > 0) {
                this.completed.push(sentence)
            }
            boundary = this.current.search(/[.!?…]/u)
        }
        if (this.repeats(words(this.current))) {
            this.looped = true
            return true
        }
        return false
    }

    private repeats(sentence: string[]): boolean {
        if (sentence.length < this.prefixWords) {
            return false
        }
        const head = sentence.slice(0, this.prefixWords).join(' ')
        return this.completed.some(
            (earlier) => earlier.length >= this.prefixWords && earlier.slice(0, this.prefixWords).join(' ') === head,
        )
    }
}

/**
 * Passes the transcript of one agent turn through unchanged and calls onLoop when the turn starts
 * to repeat itself.
 */
export function watchTurnForLoop<T extends string | { text: string }>(
    source: ReadableStream<T>,
    onLoop: (turnText: string) => void,
): ReadableStream<T> {
    const detector = new TurnLoopDetector()
    let turnText = ''
    return source.pipeThrough(
        new TransformStream<T, T>({
            transform(chunk, controller) {
                const text = typeof chunk === 'string' ? chunk : chunk.text
                turnText += text
                if (detector.push(text)) {
                    onLoop(turnText)
                }
                controller.enqueue(chunk)
            },
        }),
    )
}
