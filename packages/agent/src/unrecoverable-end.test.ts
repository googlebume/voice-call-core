import { describe, expect, test } from 'bun:test'
import { createUnrecoverableEnd } from './unrecoverable-end.js'

function harness(options: { committed?: boolean; speakingTicks?: number } = {}) {
    const state = { committed: options.committed ?? false, ended: [] as string[], slept: 0 }
    let ticks = 0
    const unrecoverable = createUnrecoverableEnd({
        sessionId: 'session-1',
        isHangupCommitted: () => state.committed,
        commitHangup: () => {
            state.committed = true
        },
        isClientSpeaking: () => ticks < (options.speakingTicks ?? 0),
        endSession: (reason) => {
            state.ended.push(reason)
        },
        sleep: async () => {
            ticks += 1
            state.slept += 1
        },
        pollMs: 400,
        maxWaitMs: 20_000,
    })
    return { state, unrecoverable }
}

describe('createUnrecoverableEnd', () => {
    test('ends the call through the regular end path with reason error', async () => {
        const { state, unrecoverable } = harness()

        await unrecoverable.end('error_budget_exhausted')

        expect(state.ended).toEqual(['error'])
        expect(state.committed).toBe(true)
        expect(unrecoverable.handled).toBe(true)
    })

    test('commits the hangup before waiting out the client', async () => {
        const { state, unrecoverable } = harness({ speakingTicks: 3 })
        let committedBeforeEnd = false

        const pending = unrecoverable.end('recovery_timeout')
        committedBeforeEnd = state.committed && state.ended.length === 0
        await pending

        expect(committedBeforeEnd).toBe(true)
        expect(state.slept).toBe(3)
        expect(state.ended).toEqual(['error'])
    })

    test('a second unrecoverable error does not end the call again', async () => {
        const { state, unrecoverable } = harness({ speakingTicks: 2 })

        const first = unrecoverable.end('recovery_timeout')
        const second = unrecoverable.end('error_budget_exhausted')
        await Promise.all([first, second])
        await unrecoverable.end('recovery_timeout')

        expect(state.ended).toEqual(['error'])
    })

    test('stays out of a hangup that is already committed', async () => {
        const { state, unrecoverable } = harness({ committed: true })

        await unrecoverable.end('error_budget_exhausted')

        expect(state.ended).toEqual([])
        expect(unrecoverable.handled).toBe(false)
    })
})
