import { describe, expect, test } from 'bun:test'
import { voiceOrchHost } from './session-config.js'

describe('voiceOrchHost', () => {
    test('returns the host of a valid orch URL', () => {
        expect(voiceOrchHost('http://localhost:6014')).toBe('localhost:6014')
        expect(voiceOrchHost('http://backend:6014/')).toBe('backend:6014')
    })

    test('marks a broken URL without throwing', () => {
        expect(voiceOrchHost('not-a-url')).toBe('invalid-url')
    })
})
