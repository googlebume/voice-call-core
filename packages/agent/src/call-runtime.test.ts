import { afterEach, describe, expect, test } from 'bun:test'
import { reportSessionStarted } from './call-runtime.js'
import type { WorkerConfig } from './config.js'
import type { Publisher } from './publisher.js'

const config = { voiceOrchUrl: 'http://voice-orch.test', internalToken: 'x'.repeat(32) } as WorkerConfig
const originalFetch = globalThis.fetch

afterEach(() => {
    globalThis.fetch = originalFetch
})

function orchestrator(statuses: Array<number | 'network'>): { bodies: Array<{ event: string; occurred_at: string }> } {
    const seen = { bodies: [] as Array<{ event: string; occurred_at: string }> }
    let call = 0
    globalThis.fetch = (async (_url: string, init?: { body?: string }) => {
        seen.bodies.push(JSON.parse(init?.body ?? '{}') as { event: string; occurred_at: string })
        const next = statuses[Math.min(call, statuses.length - 1)]
        call += 1
        if (next === 'network' || next === undefined) {
            throw new TypeError('fetch failed')
        }
        return new Response('{}', { status: next })
    }) as unknown as typeof fetch
    return seen
}

function publisher(): { publisher: Publisher; marks: number[] } {
    const marks: number[] = []
    return {
        marks,
        publisher: {
            markMediaStart: () => {
                marks.push(Date.now())
            },
        } as unknown as Publisher,
    }
}

async function settle(): Promise<void> {
    await new Promise((resolve) => {
        setTimeout(resolve, 20)
    })
}

describe('reportSessionStarted', () => {
    test('a delivered started is sent once', async () => {
        const seen = orchestrator([204])
        const media = publisher()

        await reportSessionStarted(config, 'session-1', media.publisher, {
            shouldContinue: () => true,
            backoffMs: [1, 1],
        })
        await settle()

        expect(seen.bodies.map((body) => body.event)).toEqual(['started'])
        expect(media.marks).toHaveLength(1)
    })

    test('a lost started is retried in the background with the original timestamp', async () => {
        const seen = orchestrator(['network', 503, 204])
        const media = publisher()
        const slept: number[] = []

        await reportSessionStarted(config, 'session-1', media.publisher, {
            shouldContinue: () => true,
            backoffMs: [2_000, 4_000, 8_000, 16_000],
            sleep: async (ms) => {
                slept.push(ms)
            },
        })
        expect(media.marks).toHaveLength(1)
        await settle()

        expect(seen.bodies.map((body) => body.event)).toEqual(['started', 'started', 'started'])
        expect(new Set(seen.bodies.map((body) => body.occurred_at)).size).toBe(1)
        expect(slept).toEqual([2_000, 4_000])
    })

    test('the media clock starts without waiting for the retries', async () => {
        orchestrator(['network'])
        const media = publisher()
        let releaseSleep: () => void = () => undefined

        await reportSessionStarted(config, 'session-1', media.publisher, {
            shouldContinue: () => true,
            backoffMs: [2_000],
            sleep: () =>
                new Promise<void>((resolve) => {
                    releaseSleep = resolve
                }),
        })

        expect(media.marks).toHaveLength(1)
        releaseSleep()
        await settle()
    })

    test('a rejected started is not retried', async () => {
        const seen = orchestrator([422])

        await reportSessionStarted(config, 'session-1', publisher().publisher, {
            shouldContinue: () => true,
            backoffMs: [1, 1],
        })
        await settle()

        expect(seen.bodies).toHaveLength(1)
    })

    test('stops once the call ended, was detached or paused', async () => {
        const seen = orchestrator([503])
        let live = true

        await reportSessionStarted(config, 'session-1', publisher().publisher, {
            shouldContinue: () => live,
            backoffMs: [1, 1, 1, 1],
            sleep: async () => {
                live = false
            },
        })
        await settle()

        expect(seen.bodies).toHaveLength(1)
    })

    test('gives up after the last retry', async () => {
        const seen = orchestrator([503])

        await reportSessionStarted(config, 'session-1', publisher().publisher, {
            shouldContinue: () => true,
            backoffMs: [1, 1, 1, 1],
            sleep: async () => undefined,
        })
        await settle()

        expect(seen.bodies).toHaveLength(5)
    })
})
