import { describe, expect, test } from 'bun:test'
import { CallClock } from './call-clock.js'

function fakeNow(): { now: () => number; advance: (ms: number) => void } {
    let current = 1_000
    return {
        now: () => current,
        advance: (ms: number) => {
            current += ms
        },
    }
}

describe('CallClock', () => {
    test('counts the time since the call started', () => {
        const time = fakeNow()
        const clock = new CallClock(time.now(), time.now)

        time.advance(12_000)

        expect(clock.elapsedSeconds()).toBe(12)
    })

    test('stands still while paused and excludes the pause afterwards', () => {
        const time = fakeNow()
        const clock = new CallClock(time.now(), time.now)

        time.advance(10_000)
        clock.pause()
        time.advance(30_000)
        expect(clock.isPaused()).toBe(true)
        expect(clock.elapsedSeconds()).toBe(10)

        clock.resume()
        time.advance(5_000)
        expect(clock.isPaused()).toBe(false)
        expect(clock.elapsedSeconds()).toBe(15)
    })

    test('ignores a repeated pause or a resume without a pause', () => {
        const time = fakeNow()
        const clock = new CallClock(time.now(), time.now)

        clock.resume()
        time.advance(4_000)
        clock.pause()
        time.advance(2_000)
        clock.pause()
        time.advance(2_000)
        clock.resume()
        time.advance(1_000)

        expect(clock.elapsedSeconds()).toBe(5)
    })
})
