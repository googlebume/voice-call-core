import { describe, expect, test } from 'bun:test'
import { PacingTracker, phaseAt } from './pacing.js'

describe('phaseAt', () => {
    test('maps elapsed time to phases', () => {
        expect(phaseAt(30_000, 240, 480)).toBe('discovery')
        expect(phaseAt(120_000, 240, 480)).toBe('pressure')
        expect(phaseAt(300_000, 240, 480)).toBe('decision')
        expect(phaseAt(500_000, 240, 480)).toBe('wrapup')
    })
})

describe('PacingTracker', () => {
    test('reports first phase without change', () => {
        const tracker = new PacingTracker(240, 480)
        const first = tracker.check(30_000)
        expect(first.phase).toBe('discovery')
        expect(first.changed).toBe(false)
    })

    test('reports phase change once', () => {
        const tracker = new PacingTracker(240, 480)
        tracker.check(30_000)
        const second = tracker.check(120_000)
        expect(second.phase).toBe('pressure')
        expect(second.changed).toBe(true)
        const third = tracker.check(130_000)
        expect(third.phase).toBe('pressure')
        expect(third.changed).toBe(false)
    })
})
