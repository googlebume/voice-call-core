import { describe, expect, test } from 'bun:test'
import { AGENT_LOCALES } from './locale.js'
import { buildInputAudioTranscription, transcriptionLanguage } from './transcription.js'

describe('transcription', () => {
    test('кожна локаль має ISO-639-1 код і підказку', () => {
        for (const locale of AGENT_LOCALES) {
            const opts = buildInputAudioTranscription(locale, 'gpt-4o-mini-transcribe')
            expect(opts.language).toMatch(/^[a-z]{2}$/)
            expect(opts.prompt.length).toBeGreaterThan(0)
        }
    })

    test('мова транскрипції відповідає локалі сесії', () => {
        expect(transcriptionLanguage('uk')).toBe('uk')
        expect(transcriptionLanguage('de')).toBe('de')
        expect(transcriptionLanguage('es')).toBe('es')
    })

    test('модель транскрипції береться з конфігурації', () => {
        expect(buildInputAudioTranscription('uk', 'gpt-4o-transcribe').model).toBe('gpt-4o-transcribe')
    })
})
