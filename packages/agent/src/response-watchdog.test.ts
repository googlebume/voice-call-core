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
})
