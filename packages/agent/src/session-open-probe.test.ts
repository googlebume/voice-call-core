import { afterEach, describe, expect, mock, test } from 'bun:test'
import type { WorkerConfig } from './config.js'
import { probeSessionOpen } from './session-config.js'

const workerConfig = {
    voiceOrchUrl: 'http://voice-orch.test',
    internalToken: 'x'.repeat(32),
    requestTimeoutMs: 1_000,
} as WorkerConfig

const originalFetch = globalThis.fetch

function respondWith(response: () => Promise<Response>): string[] {
    const urls: string[] = []
    globalThis.fetch = mock(async (url: string | URL | Request): Promise<Response> => {
        urls.push(String(url))
        return response()
    }) as unknown as typeof globalThis.fetch
    return urls
}

afterEach(() => {
    globalThis.fetch = originalFetch
})

describe('probeSessionOpen', () => {
    test('reports an open session while the orchestrator still serves its config', async () => {
        const urls = respondWith(async () => new Response('{}', { status: 200 }))

        expect(await probeSessionOpen(workerConfig, 'session-1')).toBe('open')
        expect(urls).toEqual(['http://voice-orch.test/internal/v1/sessions/session-1/agent-config'])
    })

    test('reports a closed session once the orchestrator no longer knows it as live', async () => {
        respondWith(async () => new Response('{}', { status: 404 }))

        expect(await probeSessionOpen(workerConfig, 'session-1')).toBe('closed')
    })

    test('stays undecided on server errors and network failures', async () => {
        respondWith(async () => new Response('{}', { status: 503 }))
        expect(await probeSessionOpen(workerConfig, 'session-1')).toBe('unknown')

        respondWith(async () => {
            throw new Error('network down')
        })
        expect(await probeSessionOpen(workerConfig, 'session-1')).toBe('unknown')
    })
})
