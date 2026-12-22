import { describe, expect, test } from 'bun:test'
import { AGENT_LOCALES } from './locale.js'
import {
    USER_SILENCE_TEXTS,
    UserSilenceWatch,
    userSilenceEnd,
    userSilencePrompt,
} from './user-silence.js'

function clock(startMs: number): { now: () => number; advance: (ms: number) => void } {
    let current = startMs
    return {
        now: () => current,
        advance: (ms: number) => {
            current += ms
        },
    }
}

function watch(time: { now: () => number }, maxPrompts = 2): UserSilenceWatch {
    return new UserSilenceWatch({ silenceMs: 7_000, maxPrompts, now: time.now })
}

describe('UserSilenceWatch', () => {
    test('до armAfterAgentTurn завжди none', () => {
        const time = clock(0)
        const silence = watch(time)
        expect(silence.check(false)).toEqual({ kind: 'none' })
        time.advance(1_000_000)
        expect(silence.check(false)).toEqual({ kind: 'none' })
    })

    test('6 999 мс none, 7 000 мс prompt(1), повторний check до markDelivered none', () => {
        const time = clock(0)
        const silence = watch(time)
        silence.armAfterAgentTurn()
        time.advance(6_999)
        expect(silence.check(false)).toEqual({ kind: 'none' })
        time.advance(1)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
        time.advance(30_000)
        expect(silence.check(false)).toEqual({ kind: 'none' })
    })

    test('markDelivered перезапускає відлік: prompt(2), потім end', () => {
        const time = clock(0)
        const silence = watch(time)
        silence.armAfterAgentTurn()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
        silence.markDelivered()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 2 })
        silence.markDelivered()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'end' })
        expect(silence.attempts).toBe(2)
    })

    test('armAfterAgentTurn під час звернення не перезапускає відлік', () => {
        const time = clock(0)
        const silence = watch(time)
        silence.armAfterAgentTurn()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
        silence.armAfterAgentTurn()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'none' })
    })

    test('onUserActivity після prompt(1) скидає лічильник', () => {
        const time = clock(0)
        const silence = watch(time)
        silence.armAfterAgentTurn()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
        silence.onUserActivity()
        expect(silence.attempts).toBe(0)
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'none' })
        silence.armAfterAgentTurn()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
    })

    test('check(true) зсуває відлік', () => {
        const time = clock(0)
        const silence = watch(time)
        silence.armAfterAgentTurn()
        time.advance(5_000)
        expect(silence.check(true)).toEqual({ kind: 'none' })
        time.advance(5_000)
        expect(silence.check(false)).toEqual({ kind: 'none' })
        time.advance(2_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
    })

    test('disarm зупиняє відлік без скидання лічильника', () => {
        const time = clock(0)
        const silence = watch(time)
        silence.armAfterAgentTurn()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
        silence.markDelivered()
        silence.disarm()
        time.advance(60_000)
        expect(silence.check(false)).toEqual({ kind: 'none' })
        expect(silence.attempts).toBe(1)
    })

    test('markDelivered після репліки співрозмовника не перезапускає відлік', () => {
        const time = clock(0)
        const silence = watch(time)
        silence.armAfterAgentTurn()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
        silence.onUserActivity()
        silence.markDelivered()
        time.advance(60_000)
        expect(silence.check(false)).toEqual({ kind: 'none' })
        expect(silence.attempts).toBe(0)
    })

    test('restartAfterPause: відлік з нуля, нагадування лише після повного інтервалу', () => {
        const time = clock(0)
        const silence = watch(time)
        silence.armAfterAgentTurn()
        time.advance(6_000)
        silence.restartAfterPause()
        time.advance(6_999)
        expect(silence.check(false)).toEqual({ kind: 'none' })
        time.advance(1)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
    })

    test('restartAfterPause озброює відлік, навіть якщо останнім говорив менеджер', () => {
        const time = clock(0)
        const silence = watch(time)
        silence.armAfterAgentTurn()
        silence.onUserActivity()
        silence.restartAfterPause()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
    })

    test('restartAfterPause зберігає зроблене нагадування, але не завершує дзвінок одразу', () => {
        const time = clock(0)
        const silence = watch(time)
        silence.armAfterAgentTurn()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
        silence.markDelivered()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 2 })
        silence.markDelivered()
        silence.restartAfterPause()
        expect(silence.attempts).toBe(1)
        time.advance(6_999)
        expect(silence.check(false)).toEqual({ kind: 'none' })
        time.advance(1)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 2 })
        silence.markDelivered()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'end' })
    })

    test('restartAfterPause після одного нагадування не скидає лічильник у нуль', () => {
        const time = clock(0)
        const silence = watch(time)
        silence.armAfterAgentTurn()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
        silence.markDelivered()
        silence.restartAfterPause()
        expect(silence.attempts).toBe(1)
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 2 })
    })

    test('restartAfterPause під час звернення не запускає другого', () => {
        const time = clock(0)
        const silence = watch(time)
        silence.armAfterAgentTurn()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 1 })
        silence.restartAfterPause()
        time.advance(60_000)
        expect(silence.check(false)).toEqual({ kind: 'none' })
        silence.markDelivered()
        time.advance(6_999)
        expect(silence.check(false)).toEqual({ kind: 'none' })
        time.advance(1)
        expect(silence.check(false)).toEqual({ kind: 'prompt', attempt: 2 })
    })

    test('maxPrompts = 0: після restartAfterPause end лише після повного інтервалу', () => {
        const time = clock(0)
        const silence = watch(time, 0)
        silence.restartAfterPause()
        time.advance(6_999)
        expect(silence.check(false)).toEqual({ kind: 'none' })
        time.advance(1)
        expect(silence.check(false)).toEqual({ kind: 'end' })
    })

    test('maxPrompts = 0 одразу end після 7 с', () => {
        const time = clock(0)
        const silence = watch(time, 0)
        silence.armAfterAgentTurn()
        time.advance(7_000)
        expect(silence.check(false)).toEqual({ kind: 'end' })
    })
})

describe('user silence texts', () => {
    test('кожна локаль має 2 непорожні prompts і непорожній end', () => {
        for (const locale of AGENT_LOCALES) {
            const texts = USER_SILENCE_TEXTS[locale]
            expect(texts.prompts.length).toBe(2)
            for (const text of texts.prompts) {
                expect(text.trim().length).toBeGreaterThan(0)
            }
            expect(texts.end.trim().length).toBeGreaterThan(0)
            expect(userSilenceEnd(locale)).toBe(texts.end)
            expect(userSilencePrompt(locale, 1)).toBe(texts.prompts[0] ?? '')
            expect(userSilencePrompt(locale, 5)).toBe(texts.prompts[1] ?? '')
        }
    })
})
