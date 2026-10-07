import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { loadConfig } from './config.js'

const REQUIRED_ENV: Readonly<Record<string, string>> = {
    LIVEKIT_URL: 'ws://livekit.test',
    LIVEKIT_API_KEY: 'test-key',
    LIVEKIT_API_SECRET: 'test-secret',
    LIVEKIT_AGENT_NAME: 'test-agent',
    OPENAI_API_KEY: 'test-openai-key',
    AGENT_WORKER_VOICE_ORCH_URL: 'http://voice-orch.test',
    VOICE_AGENT_INTERNAL_TOKEN: 'fake-internal-token-'.padEnd(32, 'x'),
}

const TOUCHED_KEYS = [...Object.keys(REQUIRED_ENV), 'AGENT_MAX_CONCURRENT_JOBS']
let saved: Map<string, string | undefined> = new Map()

beforeEach(() => {
    saved = new Map(TOUCHED_KEYS.map((key) => [key, process.env[key]]))
    for (const [key, value] of Object.entries(REQUIRED_ENV)) {
        process.env[key] = value
    }
    delete process.env['AGENT_MAX_CONCURRENT_JOBS']
})

afterEach(() => {
    for (const [key, value] of saved) {
        if (value === undefined) {
            delete process.env[key]
        } else {
            process.env[key] = value
        }
    }
})

describe('loadConfig AGENT_MAX_CONCURRENT_JOBS', () => {
    test('unset disables the job limit', () => {
        expect(loadConfig().maxConcurrentJobs).toBeNull()
    })

    test.each([
        ['', null],
        ['   ', null],
        ['0', null],
        ['1', 1],
        ['3', 3],
        [' 12 ', 12],
    ])('%p resolves to %p', (raw, expected) => {
        process.env['AGENT_MAX_CONCURRENT_JOBS'] = raw
        expect(loadConfig().maxConcurrentJobs).toBe(expected)
    })

    test.each(['-1', '1.5', 'abc', '3x', '1e2', '0x10', '99999999999999999999'])(
        '%p fails fast',
        (raw) => {
            process.env['AGENT_MAX_CONCURRENT_JOBS'] = raw
            expect(() => loadConfig()).toThrow('AGENT_MAX_CONCURRENT_JOBS')
        },
    )

    test('keeps the other worker defaults unchanged', () => {
        const config = loadConfig()
        expect(config.loadThreshold).toBe(0.75)
        expect(config.idleProcesses).toBe(1)
        expect(config.httpPort).toBe(6026)
    })
})
