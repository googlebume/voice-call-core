import { describe, expect, test } from 'bun:test'
import { DEFAULT_REALTIME_HEALTH, RealtimeHealth } from './realtime-health.js'

function clock(startMs: number): { now: () => number; advance: (ms: number) => void } {
    let current = startMs
    return {
        now: () => current,
        advance: (ms: number) => {
            current += ms
        },
    }
}

describe('RealtimeHealth', () => {
    test('перша помилка дає recovering з attempt=1', () => {
        const time = clock(0)
        const health = new RealtimeHealth({ ...DEFAULT_REALTIME_HEALTH, now: time.now })
        const decision = health.onError()
        expect(decision).toEqual({ kind: 'recovering', attempt: 1 })
        expect(health.isRecovering()).toBe(true)
    })

    test('помилок більше за maxErrors у вікні → fatal error_budget_exhausted', () => {
        const time = clock(0)
        const health = new RealtimeHealth({ ...DEFAULT_REALTIME_HEALTH, maxErrors: 3, now: time.now })
        expect(health.onError()).toEqual({ kind: 'recovering', attempt: 1 })
        time.advance(1_000)
        expect(health.onError()).toEqual({ kind: 'recovering', attempt: 2 })
        time.advance(1_000)
        expect(health.onError()).toEqual({ kind: 'recovering', attempt: 3 })
        time.advance(1_000)
        expect(health.onError()).toEqual({ kind: 'fatal', reason: 'error_budget_exhausted' })
    })

    test('onHealthy скидає лічильник: після нього бюджет знову повний', () => {
        const time = clock(0)
        const health = new RealtimeHealth({ ...DEFAULT_REALTIME_HEALTH, maxErrors: 2, now: time.now })
        health.onError()
        health.onError()
        health.onHealthy()
        expect(health.isRecovering()).toBe(false)
        expect(health.onError()).toEqual({ kind: 'recovering', attempt: 1 })
    })

    test('помилки старші за windowMs не рахуються', () => {
        const time = clock(0)
        const health = new RealtimeHealth({
            ...DEFAULT_REALTIME_HEALTH,
            maxErrors: 2,
            windowMs: 10_000,
            now: time.now,
        })
        health.onError()
        time.advance(20_000)
        expect(health.onError()).toEqual({ kind: 'recovering', attempt: 1 })
    })

    test('checkRecovery до таймауту повертає null, після — fatal recovery_timeout', () => {
        const time = clock(0)
        const health = new RealtimeHealth({
            ...DEFAULT_REALTIME_HEALTH,
            recoveryTimeoutMs: 15_000,
            now: time.now,
        })
        health.onError()
        time.advance(10_000)
        expect(health.checkRecovery()).toBeNull()
        time.advance(6_000)
        expect(health.checkRecovery()).toEqual({ kind: 'fatal', reason: 'recovery_timeout' })
    })

    test('checkRecovery поза режимом відновлення завжди null', () => {
        const time = clock(0)
        const health = new RealtimeHealth({ ...DEFAULT_REALTIME_HEALTH, now: time.now })
        expect(health.checkRecovery()).toBeNull()
        time.advance(1_000_000)
        expect(health.checkRecovery()).toBeNull()
    })
})
