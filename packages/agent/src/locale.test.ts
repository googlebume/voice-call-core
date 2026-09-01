import { describe, expect, test } from 'bun:test'
import { AGENT_LOCALES, AGENT_LOCALE_DEFAULT, toAgentLocale } from './locale.js'

describe('locale', () => {
    test('AGENT_LOCALES matches expected 6 canonical locales', () => {
        expect(AGENT_LOCALES).toEqual(['uk', 'en', 'fr', 'de', 'it', 'es'])
    })

    test('AGENT_LOCALE_DEFAULT is uk', () => {
        expect(AGENT_LOCALE_DEFAULT).toBe('uk')
    })

    test('toAgentLocale resolves valid locales', () => {
        for (const loc of AGENT_LOCALES) {
            expect(toAgentLocale(loc)).toBe(loc)
        }
    })

    test('toAgentLocale falls back to uk for invalid or unknown values', () => {
        expect(toAgentLocale('')).toBe('uk')
        expect(toAgentLocale(null)).toBe('uk')
        expect(toAgentLocale(undefined)).toBe('uk')
        expect(toAgentLocale('PL')).toBe('uk')
        expect(toAgentLocale('de-AT')).toBe('uk')
        expect(toAgentLocale(123)).toBe('uk')
        expect(toAgentLocale({})).toBe('uk')
    })
})

