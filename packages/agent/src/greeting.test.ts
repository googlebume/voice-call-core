import { describe, expect, test } from 'bun:test'
import { greetOnManagerJoin, type GreetingOutcome } from './greeting.js'

function never(): Promise<never> {
    return new Promise(() => undefined)
}

describe('greetOnManagerJoin', () => {
    test('greets once the manager is in the room', async () => {
        const order: string[] = []
        const outcomes: GreetingOutcome[] = []

        const result = await greetOnManagerJoin({
            waitForManager: async () => {
                order.push('joined')
            },
            greet: () => {
                order.push('greeted')
            },
            timeoutMs: 5_000,
            sleep: never,
            onOutcome: (outcome) => outcomes.push(outcome),
        })

        expect(result).toBe('greeted')
        expect(order).toEqual(['joined', 'greeted'])
        expect(outcomes).toEqual(['greeted'])
    })

    test('greets anyway when the manager never shows up', async () => {
        let greeted = false

        const result = await greetOnManagerJoin({
            waitForManager: never,
            greet: () => {
                greeted = true
            },
            timeoutMs: 0,
            sleep: async () => undefined,
        })

        expect(result).toBe('timeout')
        expect(greeted).toBe(true)
    })

    test('greets anyway when the wait itself fails', async () => {
        let greeted = false

        const result = await greetOnManagerJoin({
            waitForManager: () => Promise.reject(new Error('room gone')),
            greet: () => {
                greeted = true
            },
            timeoutMs: 5_000,
            sleep: never,
        })

        expect(result).toBe('error')
        expect(greeted).toBe(true)
    })

    test('greets exactly once', async () => {
        let greetCount = 0

        await greetOnManagerJoin({
            waitForManager: async () => undefined,
            greet: () => {
                greetCount += 1
            },
            timeoutMs: 0,
            sleep: async () => undefined,
        })

        expect(greetCount).toBe(1)
    })

    test('waits for the audio subscription to settle before greeting', async () => {
        const waits: number[] = []
        const order: string[] = []

        await greetOnManagerJoin({
            waitForManager: async () => {
                order.push('joined')
            },
            greet: () => {
                order.push('greeted')
            },
            timeoutMs: 5_000,
            settleMs: 1_250,
            sleep: async (ms) => {
                waits.push(ms)
            },
        })

        // The timeout branch is registered in the race too; the actual settle wait is last.
        expect(waits).toEqual([5_000, 1_250])
        expect(order).toEqual(['joined', 'greeted'])
    })
})
