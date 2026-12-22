import { afterEach, describe, expect, test } from 'bun:test'
import type { WorkerConfig } from './config.js'
import {
    parseAgentConfig,
    reportEvent,
    reportEventWithRetry,
    retryEvent,
    sendEvent,
    coreHost,
} from './session-config.js'

describe('coreHost', () => {
    test('returns the host of a valid orch URL', () => {
        expect(coreHost('http://localhost:6014')).toBe('localhost:6014')
        expect(coreHost('http://backend:6014/')).toBe('backend:6014')
    })

    test('marks a broken URL without throwing', () => {
        expect(coreHost('not-a-url')).toBe('invalid-url')
    })
})

describe('parseAgentConfig locale handling', () => {
    const basePayload = {
        session_id: 'test-session',
        system_prompt: 'test prompt',
        greeting_mode: 'agent_first',
    }

    test('defaults to uk when locale is missing', () => {
        const config = parseAgentConfig(basePayload, 'test-session')
        expect(config.locale).toBe('uk')
    })

    test('accepts valid locale es', () => {
        const config = parseAgentConfig({ ...basePayload, locale: 'es' }, 'test-session')
        expect(config.locale).toBe('es')
    })

    test('falls back to uk on unknown locale pl with warning', () => {
        const config = parseAgentConfig({ ...basePayload, locale: 'pl' }, 'test-session')
        expect(config.locale).toBe('uk')
    })

    test('parses voice provider and transcribe model', () => {
        const config = parseAgentConfig(
            {
                ...basePayload,
                voice_provider: 'gemini',
                transcribe_model: '',
                realtime_model: 'gemini-live-2.5-flash-preview',
            },
            'test-session',
        )
        expect(config.provider).toBe('gemini')
        expect(config.transcribeModel).toBe('')
        expect(config.realtimeModel).toBe('gemini-live-2.5-flash-preview')
    })

    test('reads the session profile and keeps the server document lookup flag in every profile', () => {
        const dialog = parseAgentConfig({ ...basePayload, profile: 'counterpart', kb_lookup_enabled: true }, 'test-session')
        expect(dialog.profile).toBe('counterpart')
        expect(dialog.kbLookupEnabled).toBe(true)

        const interview = parseAgentConfig({ ...basePayload, profile: 'interview', kb_lookup_enabled: true }, 'test-session')
        expect(interview.profile).toBe('interview')
        expect(interview.kbLookupEnabled).toBe(true)
        expect(parseAgentConfig({ ...basePayload, profile: 'interview', kb_lookup_enabled: false }, 'test-session').kbLookupEnabled).toBe(false)

        expect(parseAgentConfig(basePayload, 'test-session').profile).toBe('assistant')
    })

    test('follows the spoken language only when the server enables it', () => {
        const parse = (profile: string, flag?: boolean): boolean =>
            parseAgentConfig({ ...basePayload, profile, follow_spoken_language: flag }, 'test-session').followSpokenLanguage

        expect(parse('interview', true)).toBe(true)
        expect(parse('interview')).toBe(false)
        expect(parse('assistant', true)).toBe(true)
        expect(parse('counterpart')).toBe(false)
    })

    test('parses the GPT-Live backend model and reasoning effort', () => {
        const config = parseAgentConfig(
            {
                ...basePayload,
                realtime_model: 'gpt-live-1',
                live_backend_model: ' gpt-5.6-luna ',
                live_backend_reasoning_effort: 'low',
            },
            'test-session',
        )
        expect(config.liveBackendModel).toBe('gpt-5.6-luna')
        expect(config.liveBackendReasoningEffort).toBe('low')
    })

    test('a server without GPT-Live fields leaves the backend empty', () => {
        const config = parseAgentConfig(basePayload, 'test-session')
        expect(config.liveBackendModel).toBe('')
        expect(config.liveBackendReasoningEffort).toBe('')
    })

    test('refuses an unknown provider', () => {
        expect(() =>
            parseAgentConfig({ ...basePayload, voice_provider: 'unknown-provider' }, 'test-session'),
        ).toThrow('unknown voice provider')
    })
})

describe('agent event delivery', () => {
    const cfg = { coreUrl: 'http://voice-orch.test', internalToken: 'x'.repeat(32) } as WorkerConfig
    const event = { event: 'user_left', occurred_at: '2026-10-12T10:00:00.000Z' } as const
    const originalFetch = globalThis.fetch

    function respondWith(...responses: Array<number | 'network' | 'timeout'>): { bodies: string[] } {
        const seen = { bodies: [] as string[] }
        let call = 0
        globalThis.fetch = (async (_url: string, init?: { body?: string }) => {
            seen.bodies.push(init?.body ?? '')
            const next = responses[Math.min(call, responses.length - 1)]
            call += 1
            if (next === 'timeout') {
                throw new DOMException('The operation timed out.', 'TimeoutError')
            }
            if (next === 'network' || next === undefined) {
                throw new TypeError('fetch failed')
            }
            return new Response('{}', { status: next })
        }) as unknown as typeof fetch
        return seen
    }

    afterEach(() => {
        globalThis.fetch = originalFetch
    })

    test.each([
        [204, 'delivered'],
        [400, 'rejected'],
        [404, 'rejected'],
        [422, 'rejected'],
        [429, 'retryable'],
        [500, 'retryable'],
        [503, 'retryable'],
    ] as const)('status %d is %s', async (status, want) => {
        respondWith(status)
        expect(await sendEvent(cfg, 'session-1', event)).toBe(want)
    })

    test('a network error is retryable and reportEvent still never throws', async () => {
        respondWith('network')
        expect(await sendEvent(cfg, 'session-1', event)).toBe('retryable')
        expect(await reportEvent(cfg, 'session-1', event)).toBeUndefined()
    })

    test('retries with the given backoff and resends the same payload', async () => {
        const seen = respondWith(503, 'network', 204)
        const slept: number[] = []

        const delivery = await reportEventWithRetry(cfg, 'session-1', event, {
            backoffMs: [500, 1_000, 2_000],
            sleep: async (ms) => {
                slept.push(ms)
            },
        })

        expect(delivery).toBe('delivered')
        expect(slept).toEqual([500, 1_000])
        expect(seen.bodies).toHaveLength(3)
        expect(new Set(seen.bodies).size).toBe(1)
    })

    test('stops at the first rejection', async () => {
        const seen = respondWith(503, 422)

        const delivery = await reportEventWithRetry(cfg, 'session-1', event, {
            backoffMs: [1, 1, 1],
            sleep: async () => undefined,
        })

        expect(delivery).toBe('rejected')
        expect(seen.bodies).toHaveLength(2)
    })

    test('gives up after the last backoff', async () => {
        const seen = respondWith('network')

        const delivery = await reportEventWithRetry(cfg, 'session-1', event, {
            backoffMs: [1, 1],
            sleep: async () => undefined,
        })

        expect(delivery).toBe('retryable')
        expect(seen.bodies).toHaveLength(3)
    })

    test('a timeout is not retried unless the event is idempotent', async () => {
        const options = { backoffMs: [1, 1], sleep: async () => undefined }

        const once = respondWith('timeout', 204)
        expect(await reportEventWithRetry(cfg, 'session-1', event, options)).toBe('timed_out')
        expect(once.bodies).toHaveLength(1)

        const retried = respondWith('timeout', 204)
        expect(await reportEventWithRetry(cfg, 'session-1', event, { ...options, retryOnTimeout: true })).toBe(
            'delivered',
        )
        expect(retried.bodies).toHaveLength(2)
    })

    test('a healthy delivery is sent once', async () => {
        const seen = respondWith(204)

        const delivery = await reportEventWithRetry(cfg, 'session-1', event, {
            backoffMs: [1, 1],
            sleep: async () => undefined,
        })

        expect(delivery).toBe('delivered')
        expect(seen.bodies).toHaveLength(1)
    })

    test('stops retrying once the caller says so', async () => {
        const seen = respondWith(503)
        let allowed = 1

        const delivery = await retryEvent(cfg, 'session-1', event, {
            backoffMs: [1, 1, 1],
            sleep: async () => undefined,
            shouldContinue: () => {
                allowed -= 1
                return allowed >= 0
            },
        })

        expect(delivery).toBe('retryable')
        expect(seen.bodies).toHaveLength(0)
    })
})
