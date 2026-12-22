import { describe, expect, test } from 'bun:test'
import { DEFAULT_RESPONSE_WATCHDOG, ResponseWatchdog } from './response-watchdog.js'

function clock(startMs: number): { now: () => number; advance: (ms: number) => void } {
    let current = startMs
    return {
        now: () => current,
        advance: (ms: number) => {
            current += ms
        },
    }
}

describe('ResponseWatchdog', () => {
    test('без завершеного ходу співрозмовника завжди ok', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        expect(watchdog.check()).toEqual({ kind: 'ok' })
        time.advance(1_000_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('до nudgeAfterMs — ok', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({
            ...DEFAULT_RESPONSE_WATCHDOG,
            nudgeAfterMs: 12_000,
            fatalAfterMs: 25_000,
            now: time.now,
        })
        watchdog.onUserTurnEnded()
        time.advance(11_999)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('після nudgeAfterMs — одноразовий nudge', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({
            ...DEFAULT_RESPONSE_WATCHDOG,
            nudgeAfterMs: 12_000,
            fatalAfterMs: 25_000,
            now: time.now,
        })
        watchdog.onUserTurnEnded()
        time.advance(12_000)
        expect(watchdog.check()).toEqual({ kind: 'nudge' })
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('після fatalAfterMs — fatal', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({
            ...DEFAULT_RESPONSE_WATCHDOG,
            nudgeAfterMs: 12_000,
            fatalAfterMs: 25_000,
            now: time.now,
        })
        watchdog.onUserTurnEnded()
        time.advance(25_000)
        expect(watchdog.check()).toEqual({ kind: 'fatal' })
    })

    test('onAgentActivity скидає очікування: nudge більше не приходить', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({
            ...DEFAULT_RESPONSE_WATCHDOG,
            nudgeAfterMs: 12_000,
            fatalAfterMs: 25_000,
            now: time.now,
        })
        watchdog.onUserTurnEnded()
        time.advance(5_000)
        watchdog.onAgentActivity()
        time.advance(20_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('новий хід співрозмовника після nudge перезапускає очікування (можливий другий nudge)', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({
            ...DEFAULT_RESPONSE_WATCHDOG,
            nudgeAfterMs: 12_000,
            fatalAfterMs: 25_000,
            now: time.now,
        })
        watchdog.onUserTurnEnded()
        time.advance(12_000)
        expect(watchdog.check()).toEqual({ kind: 'nudge' })
        watchdog.onUserTurnEnded()
        time.advance(12_000)
        expect(watchdog.check()).toEqual({ kind: 'nudge' })
    })

    test('поки співрозмовник говорить, fatal не настає навіть після fatalAfterMs', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.onUserTurnEnded()
        watchdog.onUserSpeaking(true)
        time.advance(60_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('після того як співрозмовник замовк, відлік починається заново', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({
            ...DEFAULT_RESPONSE_WATCHDOG,
            nudgeAfterMs: 6_000,
            fatalAfterMs: 14_000,
            now: time.now,
        })
        watchdog.onUserTurnEnded()
        watchdog.onUserSpeaking(true)
        time.advance(20_000)
        watchdog.onUserSpeaking(false)
        time.advance(5_999)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
        time.advance(1)
        expect(watchdog.check()).toEqual({ kind: 'nudge' })
        time.advance(8_000)
        expect(watchdog.check()).toEqual({ kind: 'fatal' })
    })

    test('пауза не скидає nudge: мертва модель після короткого сплеску мовлення все одно дає fatal', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({
            ...DEFAULT_RESPONSE_WATCHDOG,
            nudgeAfterMs: 6_000,
            fatalAfterMs: 14_000,
            now: time.now,
        })
        watchdog.onUserTurnEnded()
        time.advance(6_000)
        expect(watchdog.check()).toEqual({ kind: 'nudge' })
        watchdog.onUserSpeaking(true)
        watchdog.onUserSpeaking(false)
        time.advance(14_000)
        expect(watchdog.check()).toEqual({ kind: 'fatal' })
    })

    test('пауза дзвінка скидає очікування: ні nudge, ні fatal, поки вона триває', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.onUserTurnEnded()
        time.advance(3_000)
        watchdog.setPaused(true)
        time.advance(60_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('хід співрозмовника, що дійшов під час паузи дзвінка, не запускає очікування', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.setPaused(true)
        watchdog.onUserTurnEnded()
        watchdog.onUserSpeaking(false)
        time.advance(60_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
        watchdog.setPaused(false)
        time.advance(60_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('після зняття паузи дзвінка сторож знову працює як раніше', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({
            ...DEFAULT_RESPONSE_WATCHDOG,
            nudgeAfterMs: 6_000,
            fatalAfterMs: 14_000,
            now: time.now,
        })
        watchdog.onUserTurnEnded()
        time.advance(6_000)
        expect(watchdog.check()).toEqual({ kind: 'nudge' })
        watchdog.setPaused(true)
        watchdog.setPaused(false)
        watchdog.onUserTurnEnded()
        time.advance(6_000)
        expect(watchdog.check()).toEqual({ kind: 'nudge' })
        time.advance(8_000)
        expect(watchdog.check()).toEqual({ kind: 'fatal' })
    })

    test('без очікування onUserSpeaking(false) нічого не запускає', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.onUserSpeaking(true)
        watchdog.onUserSpeaking(false)
        time.advance(60_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    // GPT-Live відповідає раніше, ніж фіналізує транскрипт співрозмовника: кінець його ходу
    // приходить, коли клієнт уже говорить. Довга відповідь не є мовчанням моделі.
    test('кінець ходу співрозмовника посеред мовлення клієнта не запускає відлік', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.onAgentSpeaking(true)
        time.advance(500)
        watchdog.onUserTurnEnded()
        time.advance(15_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
        watchdog.onAgentSpeaking(false)
        time.advance(DEFAULT_RESPONSE_WATCHDOG.fatalAfterMs)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('поки клієнт говорить, відлік не досягає fatal', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.onUserTurnEnded()
        time.advance(1_000)
        watchdog.onAgentSpeaking(true)
        time.advance(30_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('перехід у thinking без мовлення не скидає відлік мертвої моделі', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.onUserTurnEnded()
        watchdog.onAgentSpeaking(false)
        time.advance(DEFAULT_RESPONSE_WATCHDOG.fatalAfterMs)
        expect(watchdog.check()).toEqual({ kind: 'fatal' })
    })

    describe('проміжні слова співрозмовника (Gemini фіналізує транскрипт лише разом із відповіддю)', () => {
        const make = (): { watchdog: ResponseWatchdog; time: ReturnType<typeof clock> } => {
            const time = clock(0)
            return { time, watchdog: new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now }) }
        }

        test('слова, а потім тиша співрозмовника — без фінального транскрипту все одно nudge', () => {
            const { watchdog, time } = make()
            watchdog.onUserSpeaking(true)
            watchdog.onUserWords()
            time.advance(3_000)
            watchdog.onUserSpeaking(false)
            time.advance(DEFAULT_RESPONSE_WATCHDOG.nudgeAfterMs - 1)
            expect(watchdog.check()).toEqual({ kind: 'ok' })
            time.advance(1)
            expect(watchdog.check()).toEqual({ kind: 'nudge' })
        })

        test('слова прийшли вже після тиші співрозмовника — очікування від моменту слів', () => {
            const { watchdog, time } = make()
            watchdog.onUserSpeaking(true)
            watchdog.onUserSpeaking(false)
            time.advance(10_000)
            expect(watchdog.check()).toEqual({ kind: 'ok' })
            watchdog.onUserWords()
            time.advance(DEFAULT_RESPONSE_WATCHDOG.nudgeAfterMs)
            expect(watchdog.check()).toEqual({ kind: 'nudge' })
        })

        test('шум без слів не озброює сторожа', () => {
            const { watchdog, time } = make()
            watchdog.onUserSpeaking(true)
            watchdog.onUserSpeaking(false)
            time.advance(60_000)
            expect(watchdog.check()).toEqual({ kind: 'ok' })
        })

        test('клієнт відповів — пізніша пауза співрозмовника без нових слів не озброює', () => {
            const { watchdog, time } = make()
            watchdog.onUserSpeaking(true)
            watchdog.onUserWords()
            watchdog.onUserSpeaking(false)
            watchdog.onAgentSpeaking(true)
            watchdog.onAgentActivity()
            watchdog.onAgentSpeaking(false)
            watchdog.onUserSpeaking(true)
            watchdog.onUserSpeaking(false)
            time.advance(60_000)
            expect(watchdog.check()).toEqual({ kind: 'ok' })
        })

        test('слова під час мовлення клієнта не озброюють після його репліки', () => {
            const { watchdog, time } = make()
            watchdog.onAgentSpeaking(true)
            watchdog.onUserWords()
            watchdog.onAgentSpeaking(false)
            time.advance(60_000)
            expect(watchdog.check()).toEqual({ kind: 'ok' })
        })

        test('на паузі слова ігноруються', () => {
            const { watchdog, time } = make()
            watchdog.setPaused(true)
            watchdog.onUserWords()
            watchdog.setPaused(false)
            watchdog.onUserSpeaking(false)
            time.advance(60_000)
            expect(watchdog.check()).toEqual({ kind: 'ok' })
        })

        test('після nudge повторні слова того ж ходу не скидають очікування — fatal настає', () => {
            const { watchdog, time } = make()
            watchdog.onUserWords()
            time.advance(DEFAULT_RESPONSE_WATCHDOG.nudgeAfterMs)
            expect(watchdog.check()).toEqual({ kind: 'nudge' })
            watchdog.onUserWords()
            time.advance(DEFAULT_RESPONSE_WATCHDOG.fatalAfterMs - DEFAULT_RESPONSE_WATCHDOG.nudgeAfterMs)
            expect(watchdog.check()).toEqual({ kind: 'fatal' })
        })
    })
})
