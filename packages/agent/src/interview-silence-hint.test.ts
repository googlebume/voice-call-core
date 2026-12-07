import { describe, expect, test } from 'bun:test'
import {
    AUTHORING_SILENCE_HINT_MS,
    AUTHORING_SILENCE_HINT_TEXTS,
    AuthoringSilenceHint,
    authoringSilenceHintInstruction,
} from './authoring-silence-hint.js'
import { ManagerSilenceWatch, managerSilenceWatchFor } from './manager-silence.js'

function clock(): { now: () => number; advance: (ms: number) => void } {
    let current = 0
    return {
        now: () => current,
        advance: (ms) => {
            current += ms
        },
    }
}

function secondsOfSilence(hint: AuthoringSilenceHint, advance: (ms: number) => void, seconds: number): number[] {
    const fired: number[] = []
    for (let second = 1; second <= seconds; second += 1) {
        advance(1_000)
        if (hint.check(false)) {
            fired.push(second)
        }
    }
    return fired
}

describe('authoring silence', () => {
    test('60 s of silence in an interview: no line check, no silence ending, the hint once at 30 s', () => {
        const time = clock()
        const watch = managerSilenceWatchFor('authoring', { silenceMs: 7_000, maxPrompts: 2, now: time.now })
        const hint = new AuthoringSilenceHint({ silenceMs: AUTHORING_SILENCE_HINT_MS, now: time.now })

        expect(watch).toBeNull()
        expect(secondsOfSilence(hint, time.advance, 60)).toEqual([30])
    })

    test('any speech starts a new silence period with its own hint', () => {
        const time = clock()
        const hint = new AuthoringSilenceHint({ silenceMs: AUTHORING_SILENCE_HINT_MS, now: time.now })

        expect(secondsOfSilence(hint, time.advance, 31)).toEqual([30])
        hint.onSpeech()
        expect(secondsOfSilence(hint, time.advance, 29)).toEqual([])
        expect(secondsOfSilence(hint, time.advance, 1)).toEqual([1])
    })

    test('a busy line holds the hint back', () => {
        const time = clock()
        const hint = new AuthoringSilenceHint({ silenceMs: AUTHORING_SILENCE_HINT_MS, now: time.now })

        time.advance(29_000)
        expect(hint.check(true)).toBe(false)
        time.advance(29_000)
        expect(hint.check(false)).toBe(false)
        time.advance(1_000)
        expect(hint.check(false)).toBe(true)
    })

    test('the hint is spoken in the session language', () => {
        expect(authoringSilenceHintInstruction('uk')).toContain('Можете пропустити це питання, повернемося до нього пізніше.')
        for (const locale of ['uk', 'en', 'de', 'es', 'fr', 'it'] as const) {
            expect(authoringSilenceHintInstruction(locale)).toContain(AUTHORING_SILENCE_HINT_TEXTS[locale])
        }
    })

    test('a training call keeps its silence watchdog and line check', () => {
        const time = clock()
        for (const mode of ['free', 'training', 'exam'] as const) {
            const watch = managerSilenceWatchFor(mode, { silenceMs: 7_000, maxPrompts: 2, now: time.now })
            expect(watch).toBeInstanceOf(ManagerSilenceWatch)
            watch?.armAfterAgentTurn()
            time.advance(7_000)
            expect(watch?.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
        }
    })
})
