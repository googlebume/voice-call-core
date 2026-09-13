import { afterEach, describe, expect, mock, test } from 'bun:test'
import { ControlHandler } from './control.js'
import type { WorkerConfig } from './config.js'

/**
 * Найнебезпечніше місце всієї фічі: піти з кімнати більше не означає покласти слухавку.
 * Якщо звідси все ще вилетить `ended`, розмова, збережена для повернення, помре за секунду -
 * і жоден інший тест цього не побачить.
 */

const workerConfig = {
    voiceOrchUrl: 'http://voice-orch.test',
    internalToken: 'x'.repeat(32),
} as WorkerConfig

interface Recorded {
    events: string[]
    published: string[]
    shutdowns: string[]
}

interface BuildHandlerOptions {
    hardStopSeconds?: number | null
    waitForClientSilence?: (onTimeout?: () => void) => Promise<void>
}

function buildHandler(
    options: BuildHandlerOptions = {},
): { control: ControlHandler; recorded: Recorded; endedCalls: number } {
    const recorded: Recorded = { events: [], published: [], shutdowns: [] }
    let endedCalls = 0

    const originalFetch = globalThis.fetch
    globalThis.fetch = mock(async (_url: string | URL | Request, init?: RequestInit) => {
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { event: string }) : null
        if (body !== null) {
            recorded.events.push(body.event)
        }
        return new Response('{}', { status: 200 })
    }) as typeof globalThis.fetch
    restoreFetch = () => {
        globalThis.fetch = originalFetch
    }

    const control = new ControlHandler({
        room: { on: () => undefined } as never,
        session: { interrupt: () => undefined } as never,
        publisher: {
            ended: (reason: string) => {
                recorded.published.push(reason)
            },
            state: () => undefined,
        } as never,
        tracker: { setPaused: () => undefined } as never,
        config: workerConfig,
        sessionId: 'session-1',
        ctx: {
            shutdown: (reason: string) => {
                recorded.shutdowns.push(reason)
            },
        } as never,
        hardStopSeconds: options.hardStopSeconds ?? null,
        onEnded: () => {
            endedCalls += 1
        },
        onDetached: () => undefined,
        waitForClientSilence: options.waitForClientSilence ?? (async () => undefined),
    })

    return {
        control,
        recorded,
        get endedCalls() {
            return endedCalls
        },
    }
}

let restoreFetch: (() => void) | null = null

afterEach(() => {
    restoreFetch?.()
    restoreFetch = null
})

async function flush(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 10))
}

describe('ControlHandler.detachSession', () => {
    test('reports that the manager left and never ends the session', async () => {
        const handler = buildHandler()

        handler.control.detachSession()
        await flush()

        expect(handler.recorded.events).toEqual(['manager_left'])
        expect(handler.recorded.published).toEqual([])
        expect(handler.endedCalls).toBe(0)
        expect(handler.recorded.shutdowns).toEqual(['manager_left'])
    })

    test('a second detach is a no-op', async () => {
        const handler = buildHandler()

        handler.control.detachSession()
        handler.control.detachSession()
        await flush()

        expect(handler.recorded.events).toEqual(['manager_left'])
    })

    test('a detached session refuses a later endSession', async () => {
        const handler = buildHandler()

        handler.control.detachSession()
        await flush()
        handler.control.endSession('user_hangup')
        await flush()

        expect(handler.recorded.events).toEqual(['manager_left'])
        expect(handler.recorded.published).toEqual([])
    })
})

describe('ControlHandler.endSession', () => {
    test('still ends a call the normal way', async () => {
        const handler = buildHandler()

        handler.control.endSession('user_hangup')
        await flush()

        expect(handler.recorded.published).toEqual(['user_hangup'])
        expect(handler.recorded.events).toEqual(['ended'])
        expect(handler.endedCalls).toBe(1)
    })
})

describe('ControlHandler hard stop', () => {
    test('waits for client silence before ending, not the instant the clock runs out', async () => {
        let resolveSilence: (() => void) | null = null
        const order: string[] = []
        const handler = buildHandler({
            hardStopSeconds: 0.01,
            waitForClientSilence: () =>
                new Promise((resolve) => {
                    order.push('waiting')
                    resolveSilence = () => {
                        order.push('silent')
                        resolve()
                    }
                }),
        })

        handler.control.attach()
        await flush()

        expect(order).toEqual(['waiting'])
        expect(handler.endedCalls).toBe(0)

        resolveSilence?.()
        await flush()

        expect(order).toEqual(['waiting', 'silent'])
        expect(handler.endedCalls).toBe(1)
        expect(handler.recorded.published).toEqual(['timeout'])
    })

    test('a stuck speaking state still ends once waitForClientSilence gives up', async () => {
        const handler = buildHandler({
            hardStopSeconds: 0.01,
            waitForClientSilence: async () => undefined,
        })

        handler.control.attach()
        await flush()

        expect(handler.endedCalls).toBe(1)
        expect(handler.recorded.published).toEqual(['timeout'])
    })
})
