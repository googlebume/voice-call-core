import { describe, expect, test } from 'bun:test'
import { endWhenSilent } from './hangup.js'

function harness(speakingTicks: number) {
    let ticks = 0
    const state = { ended: false, timedOut: false, slept: 0 }
    return {
        state,
        run: () =>
            endWhenSilent({
                isSpeaking: () => ticks < speakingTicks,
                end: () => {
                    state.ended = true
                },
                sleep: async () => {
                    ticks += 1
                    state.slept += 1
                },
                pollMs: 100,
                maxWaitMs: 1_000,
                onTimeout: () => {
                    state.timedOut = true
                },
            }),
    }
}

describe('endWhenSilent', () => {
    test('ends immediately when the client is already silent', async () => {
        const { state, run } = harness(0)
        await run()

        expect(state.ended).toBe(true)
        expect(state.slept).toBe(0)
    })

    test('waits out the client mid-sentence and only then ends', async () => {
        const { state, run } = harness(4)
        await run()

        expect(state.slept).toBe(4)
        expect(state.ended).toBe(true)
        expect(state.timedOut).toBe(false)
    })

    test('gives up on a stuck speaking state instead of holding the call open', async () => {
        const { state, run } = harness(Number.POSITIVE_INFINITY)
        await run()

        expect(state.timedOut).toBe(true)
        expect(state.ended).toBe(true)
        expect(state.slept).toBe(10)
    })
})
