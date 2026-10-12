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

interface HandlerOptions {
    respond?: (event: string, attempt: number) => Response
    waitForReports?: () => Promise<void>
}

function buildHandler(options: HandlerOptions = {}): { control: ControlHandler; recorded: Recorded; endedCalls: number } {
    const recorded: Recorded = { events: [], published: [], shutdowns: [] }
    let endedCalls = 0

    const originalFetch = globalThis.fetch
    globalThis.fetch = mock(async (_url: string | URL | Request, init?: RequestInit) => {
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { event: string }) : null
        if (body !== null) {
            recorded.events.push(body.event)
            const attempt = recorded.events.filter((event) => event === body.event).length
            if (options.respond !== undefined) {
                return options.respond(body.event, attempt)
            }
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
        tracker: {
            setPaused: () => undefined,
            waitForReports: options.waitForReports ?? (() => Promise.resolve()),
        } as never,
        config: workerConfig,
        sessionId: 'session-1',
        ctx: {
            shutdown: (reason: string) => {
                recorded.shutdowns.push(reason)
            },
        } as never,
        onEnded: () => {
            endedCalls += 1
        },
        onDetached: () => undefined,
        managerLeftRetry: { backoffMs: [1, 1, 1] },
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

describe('ControlHandler delivery of the last reports', () => {
    test('retries manager_left after an outage and only then leaves the job', async () => {
        const handler = buildHandler({
            respond: (event, attempt) =>
                event === 'manager_left' && attempt === 1
                    ? new Response('{}', { status: 503 })
                    : new Response('{}', { status: 200 }),
        })

        handler.control.detachSession()
        await flush()

        expect(handler.recorded.events).toEqual(['manager_left', 'manager_left'])
        expect(handler.recorded.shutdowns).toEqual(['manager_left'])
        expect(handler.recorded.published).toEqual([])
    })

    test('retries manager_left on rate limiting and network errors, at most three times', async () => {
        const handler = buildHandler({
            respond: (_event, attempt) => {
                if (attempt === 1) {
                    return new Response('{}', { status: 429 })
                }
                throw new TypeError('fetch failed')
            },
        })

        handler.control.detachSession()
        await flush()

        expect(handler.recorded.events).toEqual(['manager_left', 'manager_left', 'manager_left', 'manager_left'])
        expect(handler.recorded.shutdowns).toEqual(['manager_left'])
    })

    test('does not retry manager_left the orchestrator rejected', async () => {
        const handler = buildHandler({ respond: () => new Response('{}', { status: 400 }) })

        handler.control.detachSession()
        await flush()

        expect(handler.recorded.events).toEqual(['manager_left'])
        expect(handler.recorded.shutdowns).toEqual(['manager_left'])
    })

    test('sends manager_left only after the turns in flight', async () => {
        let releaseTurns: () => void = () => undefined
        const turns = new Promise<void>((resolve) => {
            releaseTurns = resolve
        })
        const handler = buildHandler({ waitForReports: () => turns })

        handler.control.detachSession()
        await flush()
        expect(handler.recorded.events).toEqual([])

        releaseTurns()
        await flush()
        expect(handler.recorded.events).toEqual(['manager_left'])
        expect(handler.recorded.shutdowns).toEqual(['manager_left'])
    })

    test('sends ended only after the turns in flight', async () => {
        let releaseTurns: () => void = () => undefined
        const turns = new Promise<void>((resolve) => {
            releaseTurns = resolve
        })
        const handler = buildHandler({ waitForReports: () => turns })

        handler.control.endSession('error')
        await flush()
        expect(handler.recorded.published).toEqual(['error'])
        expect(handler.recorded.events).toEqual([])
        expect(handler.recorded.shutdowns).toEqual([])

        releaseTurns()
        await flush()
        expect(handler.recorded.events).toEqual(['ended'])
        expect(handler.recorded.shutdowns).toEqual(['error'])
    })

    test('does not retry ended', async () => {
        const handler = buildHandler({ respond: () => new Response('{}', { status: 503 }) })

        handler.control.endSession('user_hangup')
        await flush()

        expect(handler.recorded.events).toEqual(['ended'])
        expect(handler.recorded.shutdowns).toEqual(['user_hangup'])
    })
})

describe('ControlHandler after an unrecoverable realtime error', () => {
    test('the error end is the only end the browser and the orchestrator see', async () => {
        const handler = buildHandler()

        handler.control.endSession('error')
        await flush()
        handler.control.endSession('agent_hangup', 'refusal')
        handler.control.detachSession()
        await flush()

        expect(handler.recorded.published).toEqual(['error'])
        expect(handler.recorded.events).toEqual(['ended'])
        expect(handler.recorded.shutdowns).toEqual(['error'])
        expect(handler.endedCalls).toBe(1)
    })
})
