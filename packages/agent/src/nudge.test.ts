import { describe, expect, test } from 'bun:test'
import { Nudger } from './nudge.js'

function collector(): { texts: string[]; deliver: (text: string) => Promise<void> } {
    const texts: string[] = []
    return {
        texts,
        deliver: (text: string) => {
            texts.push(text)
            return Promise.resolve()
        },
    }
}

/** Nudges are spaced by a minimum interval, so tests advance a fake clock past it. */
function clock(): { advance: (ms: number) => void; now: () => number } {
    let value = 1_000_000
    return {
        advance: (ms: number) => {
            value += ms
        },
        now: () => value,
    }
}

const PAST_INTERVAL_MS = 60_000

describe('Nudger', () => {
    test('rotates the wording of a repeated trigger', () => {
        const sink = collector()
        const time = clock()
        const nudger = new Nudger(sink.deliver, 'uk', time.now)

        for (let index = 0; index < 3; index += 1) {
            nudger.nudge('question_variety')
            time.advance(PAST_INTERVAL_MS)
        }

        expect(sink.texts).toHaveLength(3)
        expect(new Set(sink.texts).size).toBe(3)
    })

    test('drops a nudge that comes too soon after the previous one', () => {
        const sink = collector()
        const time = clock()
        const nudger = new Nudger(sink.deliver, time.now)

        nudger.nudge('repetition')
        time.advance(1_000)
        nudger.nudge('repetition')

        expect(sink.texts).toHaveLength(1)
    })

    test('a chatty client burning the variety budget still gets its wrap-up', () => {
        const sink = collector()
        const time = clock()
        const nudger = new Nudger(sink.deliver, time.now)

        for (let index = 0; index < 10; index += 1) {
            nudger.nudge('question_variety')
            time.advance(PAST_INTERVAL_MS)
        }
        nudger.nudge('wrapup')

        expect(sink.texts.at(-1)).toContain('заверши дзвінок')
    })

    test('delivers nudges in requested locale', () => {
        const sink = collector()
        const time = clock()
        const nudger = new Nudger(sink.deliver, 'en', time.now)

        nudger.nudge('wrapup')
        expect(sink.texts.at(-1)).toContain('finish the call')

        time.advance(PAST_INTERVAL_MS)
        nudger.nudge('pressure')
        expect(sink.texts.at(-1)).toContain('Exploration is over')
    })
})
