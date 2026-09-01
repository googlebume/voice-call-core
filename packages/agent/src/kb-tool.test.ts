import { describe, expect, test } from 'bun:test'
import { formatLookupResult, KB_MESSAGES } from './kb-tool.js'

describe('kb-tool', () => {
    test('formats lookup results per locale', () => {
        expect(formatLookupResult({ fragments: ['doc 1', 'doc 2'], status: 'ok' }, 'en')).toBe('doc 1\ndoc 2')
        expect(formatLookupResult({ fragments: [], status: 'empty' }, 'en')).toBe(KB_MESSAGES.en.empty)
        expect(formatLookupResult({ fragments: [], status: 'unavailable' }, 'en')).toBe(KB_MESSAGES.en.unavailable)

        expect(formatLookupResult({ fragments: [], status: 'empty' }, 'fr')).toBe(KB_MESSAGES.fr.empty)
        expect(formatLookupResult({ fragments: [], status: 'unavailable' }, 'de')).toBe(KB_MESSAGES.de.unavailable)
        expect(formatLookupResult({ fragments: [], status: 'empty' }, 'it')).toBe(KB_MESSAGES.it.empty)
        expect(formatLookupResult({ fragments: [], status: 'empty' }, 'es')).toBe(KB_MESSAGES.es.empty)
    })
})

