import { describe, expect, test } from 'bun:test'
import { startCallOrEnd } from './call-start.js'

interface StartHarness {
    steps: string[]
    endedReasons: string[]
    activeTimers: Set<string>
    stopCalls: number
}

function buildHarness(): StartHarness {
    return { steps: [], endedReasons: [], activeTimers: new Set(), stopCalls: 0 }
}

function endOnce(harness: StartHarness): () => void {
    let finished = false
    return () => {
        if (finished) {
            return
        }
        finished = true
        harness.endedReasons.push('error')
    }
}

async function runStart(
    harness: StartHarness,
    failAt: 'session.start' | 'ctx.connect' | null,
    end: () => void = endOnce(harness),
): Promise<boolean> {
    return startCallOrEnd({
        sessionId: 'session-1',
        endWithError: end,
        stopResources: () => {
            harness.stopCalls += 1
            harness.activeTimers.clear()
        },
        start: async () => {
            harness.activeTimers.add('silence')
            harness.steps.push('session.start')
            if (failAt === 'session.start') {
                throw new Error('realtime unavailable')
            }
            harness.steps.push('ctx.connect')
            if (failAt === 'ctx.connect') {
                throw new Error('room connect failed')
            }
            harness.activeTimers.add('recovery')
            harness.activeTimers.add('closing')
            harness.steps.push('registerShutdown')
        },
    })
}

describe('startCallOrEnd', () => {
    test.each(['session.start', 'ctx.connect'] as const)(
        'a failing %p ends the session with error once and stops the timers',
        async (failAt) => {
            const harness = buildHarness()

            const started = await runStart(harness, failAt)

            expect(started).toBe(false)
            expect(harness.endedReasons).toEqual(['error'])
            expect(harness.stopCalls).toBe(1)
            expect(harness.activeTimers.size).toBe(0)
            expect(harness.steps).not.toContain('registerShutdown')
        },
    )

    test('the failure is not rethrown', async () => {
        const harness = buildHarness()

        await expect(runStart(harness, 'session.start')).resolves.toBe(false)
    })

    test('an ended event already sent by the session close handler is not duplicated', async () => {
        const harness = buildHarness()
        const end = endOnce(harness)
        end()

        await runStart(harness, 'ctx.connect', end)

        expect(harness.endedReasons).toEqual(['error'])
    })

    test('a successful start sends no ended and leaves the call running', async () => {
        const harness = buildHarness()

        const started = await runStart(harness, null)

        expect(started).toBe(true)
        expect(harness.endedReasons).toEqual([])
        expect(harness.stopCalls).toBe(0)
        expect(harness.steps).toEqual(['session.start', 'ctx.connect', 'registerShutdown'])
        expect([...harness.activeTimers].sort()).toEqual(['closing', 'recovery', 'silence'])
    })
})
