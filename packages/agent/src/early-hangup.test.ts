import { describe, expect, test } from 'bun:test'
import { HangupFloor, hangupFloorSeconds } from './early-hangup.js'

describe('HangupFloor', () => {
    test('turns down a hangup asked for in the first minute', () => {
        const floor = new HangupFloor(240)

        const decision = floor.request(38)

        expect(decision.kind).toBe('defer')
        if (decision.kind === 'defer') {
            expect(decision.attempt).toBe(1)
            expect(decision.instruction).not.toBe('')
        }
    })

    test('honours a hangup once the floor is behind the call', () => {
        const floor = new HangupFloor(240)

        expect(floor.request(240).kind).toBe('commit')
        expect(floor.request(600).kind).toBe('commit')
    })

    test('escalates its wording while it keeps refusing', () => {
        const floor = new HangupFloor(240)

        const first = floor.request(20)
        const second = floor.request(45)

        expect(first.kind).toBe('defer')
        expect(second.kind).toBe('defer')
        if (first.kind === 'defer' && second.kind === 'defer') {
            expect(second.attempt).toBe(2)
            expect(second.instruction).not.toBe(first.instruction)
        }
    })

    // A client with nothing left to say must not be trapped in the call: the floor keeps the
    // exercise alive, it is not a lock.
    test('gives up refusing after the deferral budget is spent', () => {
        const floor = new HangupFloor(240, 2)

        expect(floor.request(10).kind).toBe('defer')
        expect(floor.request(20).kind).toBe('defer')
        expect(floor.request(30).kind).toBe('commit')
        expect(floor.deferredCount).toBe(2)
    })

    test('a floor of zero leaves every hangup alone', () => {
        const floor = new HangupFloor(0)

        expect(floor.request(1).kind).toBe('commit')
    })

    // Manager said "давай закінчимо" in the first minute: holding the client on the line after
    // that is what produced the hallucinated second pitch.
    test('stands aside when the manager already asked to end', () => {
        const floor = new HangupFloor(240)

        expect(floor.request(20, true).kind).toBe('commit')
        expect(floor.deferredCount).toBe(0)
    })
})

describe('hangupFloorSeconds', () => {
    test('free training answers to the platform soft minimum', () => {
        expect(hangupFloorSeconds(240, 0)).toBe(240)
    })

    // A five-minute course step has to be allowed to end inside five minutes.
    test('a course step shorter than the soft minimum gets its own planned length', () => {
        expect(hangupFloorSeconds(240, 180)).toBe(180)
    })

    test('a course step longer than the soft minimum keeps the soft minimum', () => {
        expect(hangupFloorSeconds(240, 600)).toBe(240)
    })

    test('no soft minimum means no floor', () => {
        expect(hangupFloorSeconds(0, 600)).toBe(0)
    })
})
