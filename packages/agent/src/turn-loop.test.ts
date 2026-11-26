import { describe, expect, test } from 'bun:test'
import { TurnLoopDetector, watchTurnForLoop } from './turn-loop.js'

// The transcript chunks of the dev call 09d570ec (2026-11-26), as Gemini streamed them.
const LOOPED_TURN = [
    'Що за', ' хамство.', ' Розмовляти', ' навчися,', ' тоді', ' дзвони.', ' До побачення.',
    'Сергію, ти', ' що,', ' напився', ' там?', ' Це', ' взагалі', ' ненормально,', ' до побачення.',
    'Сергію, ти', ' що,', ' напився', ' там?', ' Це', ' взагалі', ' ненормально,', ' до побачення.',
]

function firstLoopAt(chunks: readonly string[]): number {
    const detector = new TurnLoopDetector()
    return chunks.findIndex((chunk) => detector.push(chunk))
}

describe('TurnLoopDetector', () => {
    test('stops the real looped farewell four words into the repeat', () => {
        // chunk 17 is the second " напився": "Сергію ти що напився" again.
        expect(firstLoopAt(LOOPED_TURN)).toBe(17)
    })

    test('a turn without a repeat is not a loop', () => {
        expect(
            firstLoopAt(['Добрий день.', ' Мене звати Тетяна Андріївна.', ' Я дзвоню, бо зламався трактор.', ' Скільки коштує евакуація?']),
        ).toBe(-1)
    })

    test('short repeated sentences are not a loop', () => {
        expect(firstLoopAt(['Так.', ' Так.', ' Добре.', ' Добре.', ' Ну добре.'])).toBe(-1)
    })

    test('the same opening words of different sentences are compared by their first four words', () => {
        expect(firstLoopAt(['Я хочу знати ціну.', ' Я хочу знати строки.'])).toBe(-1)
        expect(firstLoopAt(['Я хочу знати ціну зараз.', ' Я хочу знати ціну зараз.'])).toBe(1)
    })

    test('reports a loop only once', () => {
        const detector = new TurnLoopDetector()
        const hits = [...LOOPED_TURN, ...LOOPED_TURN].filter((chunk) => detector.push(chunk))
        expect(hits).toHaveLength(1)
    })
})

describe('watchTurnForLoop', () => {
    test('passes every chunk through and calls onLoop once with the text so far', async () => {
        const seen: string[] = []
        const source = new ReadableStream<string>({
            start(controller) {
                for (const chunk of LOOPED_TURN) {
                    controller.enqueue(chunk)
                }
                controller.close()
            },
        })
        const out: string[] = []
        const reader = watchTurnForLoop(source, (text) => seen.push(text)).getReader()
        for (;;) {
            const { done, value } = await reader.read()
            if (done) {
                break
            }
            out.push(value)
        }
        expect(out).toEqual(LOOPED_TURN)
        expect(seen).toHaveLength(1)
        expect(seen[0]?.endsWith('Сергію, ти що, напився')).toBe(true)
    })
})
