import { describe, expect, test } from 'bun:test'
import { HangupFloor } from './early-hangup.js'

describe('HangupFloor', () => {
    test('turns down a hangup called in the first dozen seconds', () => {
        const floor = new HangupFloor()

        const decision = floor.request(5)

        expect(decision.kind).toBe('defer')
        if (decision.kind === 'defer') {
            expect(decision.attempt).toBe(1)
            expect(decision.instruction).not.toBe('')
        }
    })

    test('honours a hangup once the hard floor is behind the call', () => {
        const floor = new HangupFloor()

        expect(floor.request(12).kind).toBe('commit')
        expect(floor.request(600).kind).toBe('commit')
    })

    test('escalates its wording while it keeps refusing', () => {
        const floor = new HangupFloor()

        const first = floor.request(2)
        const second = floor.request(5)

        expect(first.kind).toBe('defer')
        expect(second.kind).toBe('defer')
        if (first.kind === 'defer' && second.kind === 'defer') {
            expect(second.attempt).toBe(2)
            expect(second.instruction).not.toBe(first.instruction)
        }
    })

    test('tracks how many times it has refused', () => {
        const floor = new HangupFloor()

        floor.request(1)
        floor.request(3)
        expect(floor.deferredCount).toBe(2)

        expect(floor.request(12).kind).toBe('commit')
        expect(floor.deferredCount).toBe(2)
    })
})
