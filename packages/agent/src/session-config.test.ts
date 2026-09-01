import { describe, expect, test } from 'bun:test'
import { parseAgentConfig, voiceOrchHost } from './session-config.js'

describe('voiceOrchHost', () => {
    test('returns the host of a valid orch URL', () => {
        expect(voiceOrchHost('http://localhost:6014')).toBe('localhost:6014')
        expect(voiceOrchHost('http://backend:6014/')).toBe('backend:6014')
    })

    test('marks a broken URL without throwing', () => {
        expect(voiceOrchHost('not-a-url')).toBe('invalid-url')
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
})
