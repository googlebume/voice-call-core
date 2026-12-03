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
    test('без завершеного ходу менеджера завжди ok', () => {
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
        watchdog.onManagerTurnEnded()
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
        watchdog.onManagerTurnEnded()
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
        watchdog.onManagerTurnEnded()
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
        watchdog.onManagerTurnEnded()
        time.advance(5_000)
        watchdog.onAgentActivity()
        time.advance(20_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('новий хід менеджера після nudge перезапускає очікування (можливий другий nudge)', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({
            ...DEFAULT_RESPONSE_WATCHDOG,
            nudgeAfterMs: 12_000,
            fatalAfterMs: 25_000,
            now: time.now,
        })
        watchdog.onManagerTurnEnded()
        time.advance(12_000)
        expect(watchdog.check()).toEqual({ kind: 'nudge' })
        watchdog.onManagerTurnEnded()
        time.advance(12_000)
        expect(watchdog.check()).toEqual({ kind: 'nudge' })
    })

    test('поки менеджер говорить, fatal не настає навіть після fatalAfterMs', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.onManagerTurnEnded()
        watchdog.onManagerSpeaking(true)
        time.advance(60_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('після того як менеджер замовк, відлік починається заново', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({
            ...DEFAULT_RESPONSE_WATCHDOG,
            nudgeAfterMs: 6_000,
            fatalAfterMs: 14_000,
            now: time.now,
        })
        watchdog.onManagerTurnEnded()
        watchdog.onManagerSpeaking(true)
        time.advance(20_000)
        watchdog.onManagerSpeaking(false)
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
        watchdog.onManagerTurnEnded()
        time.advance(6_000)
        expect(watchdog.check()).toEqual({ kind: 'nudge' })
        watchdog.onManagerSpeaking(true)
        watchdog.onManagerSpeaking(false)
        time.advance(14_000)
        expect(watchdog.check()).toEqual({ kind: 'fatal' })
    })

    test('пауза дзвінка скидає очікування: ні nudge, ні fatal, поки вона триває', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.onManagerTurnEnded()
        time.advance(3_000)
        watchdog.setPaused(true)
        time.advance(60_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('хід менеджера, що дійшов під час паузи дзвінка, не запускає очікування', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.setPaused(true)
        watchdog.onManagerTurnEnded()
        watchdog.onManagerSpeaking(false)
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
        watchdog.onManagerTurnEnded()
        time.advance(6_000)
        expect(watchdog.check()).toEqual({ kind: 'nudge' })
        watchdog.setPaused(true)
        watchdog.setPaused(false)
        watchdog.onManagerTurnEnded()
        time.advance(6_000)
        expect(watchdog.check()).toEqual({ kind: 'nudge' })
        time.advance(8_000)
        expect(watchdog.check()).toEqual({ kind: 'fatal' })
    })

    test('без очікування onManagerSpeaking(false) нічого не запускає', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.onManagerSpeaking(true)
        watchdog.onManagerSpeaking(false)
        time.advance(60_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    // GPT-Live відповідає раніше, ніж фіналізує транскрипт менеджера: кінець його ходу
    // приходить, коли клієнт уже говорить. Довга відповідь не є мовчанням моделі.
    test('кінець ходу менеджера посеред мовлення клієнта не запускає відлік', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.onAgentSpeaking(true)
        time.advance(500)
        watchdog.onManagerTurnEnded()
        time.advance(15_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
        watchdog.onAgentSpeaking(false)
        time.advance(DEFAULT_RESPONSE_WATCHDOG.fatalAfterMs)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('поки клієнт говорить, відлік не досягає fatal', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.onManagerTurnEnded()
        time.advance(1_000)
        watchdog.onAgentSpeaking(true)
        time.advance(30_000)
        expect(watchdog.check()).toEqual({ kind: 'ok' })
    })

    test('перехід у thinking без мовлення не скидає відлік мертвої моделі', () => {
        const time = clock(0)
        const watchdog = new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now })
        watchdog.onManagerTurnEnded()
        watchdog.onAgentSpeaking(false)
        time.advance(DEFAULT_RESPONSE_WATCHDOG.fatalAfterMs)
        expect(watchdog.check()).toEqual({ kind: 'fatal' })
    })

    describe('проміжні слова менеджера (Gemini фіналізує транскрипт лише разом із відповіддю)', () => {
        const make = (): { watchdog: ResponseWatchdog; time: ReturnType<typeof clock> } => {
            const time = clock(0)
            return { time, watchdog: new ResponseWatchdog({ ...DEFAULT_RESPONSE_WATCHDOG, now: time.now }) }
        }

        test('слова, а потім тиша менеджера — без фінального транскрипту все одно nudge', () => {
            const { watchdog, time } = make()
            watchdog.onManagerSpeaking(true)
            watchdog.onManagerWords()
            time.advance(3_000)
            watchdog.onManagerSpeaking(false)
            time.advance(DEFAULT_RESPONSE_WATCHDOG.nudgeAfterMs - 1)
            expect(watchdog.check()).toEqual({ kind: 'ok' })
            time.advance(1)
            expect(watchdog.check()).toEqual({ kind: 'nudge' })
        })

        test('слова прийшли вже після тиші менеджера — очікування від моменту слів', () => {
            const { watchdog, time } = make()
            watchdog.onManagerSpeaking(true)
            watchdog.onManagerSpeaking(false)
            time.advance(10_000)
            expect(watchdog.check()).toEqual({ kind: 'ok' })
            watchdog.onManagerWords()
            time.advance(DEFAULT_RESPONSE_WATCHDOG.nudgeAfterMs)
            expect(watchdog.check()).toEqual({ kind: 'nudge' })
        })

        test('шум без слів не озброює сторожа', () => {
            const { watchdog, time } = make()
            watchdog.onManagerSpeaking(true)
            watchdog.onManagerSpeaking(false)
            time.advance(60_000)
            expect(watchdog.check()).toEqual({ kind: 'ok' })
        })

        test('клієнт відповів — пізніша пауза менеджера без нових слів не озброює', () => {
            const { watchdog, time } = make()
            watchdog.onManagerSpeaking(true)
            watchdog.onManagerWords()
            watchdog.onManagerSpeaking(false)
            watchdog.onAgentSpeaking(true)
            watchdog.onAgentActivity()
            watchdog.onAgentSpeaking(false)
            watchdog.onManagerSpeaking(true)
            watchdog.onManagerSpeaking(false)
            time.advance(60_000)
            expect(watchdog.check()).toEqual({ kind: 'ok' })
        })

        test('слова під час мовлення клієнта не озброюють після його репліки', () => {
            const { watchdog, time } = make()
            watchdog.onAgentSpeaking(true)
            watchdog.onManagerWords()
            watchdog.onAgentSpeaking(false)
            time.advance(60_000)
            expect(watchdog.check()).toEqual({ kind: 'ok' })
        })

        test('на паузі слова ігноруються', () => {
            const { watchdog, time } = make()
            watchdog.setPaused(true)
            watchdog.onManagerWords()
            watchdog.setPaused(false)
            watchdog.onManagerSpeaking(false)
            time.advance(60_000)
            expect(watchdog.check()).toEqual({ kind: 'ok' })
        })

        test('після nudge повторні слова того ж ходу не скидають очікування — fatal настає', () => {
            const { watchdog, time } = make()
            watchdog.onManagerWords()
            time.advance(DEFAULT_RESPONSE_WATCHDOG.nudgeAfterMs)
            expect(watchdog.check()).toEqual({ kind: 'nudge' })
            watchdog.onManagerWords()
            time.advance(DEFAULT_RESPONSE_WATCHDOG.fatalAfterMs - DEFAULT_RESPONSE_WATCHDOG.nudgeAfterMs)
            expect(watchdog.check()).toEqual({ kind: 'fatal' })
        })
    })
})
