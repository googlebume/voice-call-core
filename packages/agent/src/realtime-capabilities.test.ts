import { describe, expect, test } from 'bun:test'
import {
    GEMINI_RULES,
    geminiLiveCapabilities,
    isGptLiveModel,
    openAIRealtimeCapabilities,
} from './realtime-capabilities.js'

describe('geminiLiveCapabilities', () => {
    const cases: ReadonlyArray<{
        model: string
        family: string
        thinking: unknown
        language: boolean
        behavior: string | undefined
    }> = [
        { model: 'gemini-3.8-live', family: 'gemini-3.8-live', thinking: undefined, language: false, behavior: 'BLOCKING' },
        { model: 'models/gemini-3.8-live', family: 'gemini-3.8-live', thinking: undefined, language: false, behavior: 'BLOCKING' },
        { model: 'gemini-3.8-live-extended-thinking', family: 'gemini-3.8-live-extended-thinking', thinking: { thinkingLevel: 'LOW' }, language: false, behavior: 'NON_BLOCKING' },
        { model: 'gemini-3.1-flash-live-preview', family: 'gemini-3.1-live', thinking: { thinkingLevel: 'MINIMAL' }, language: true, behavior: undefined },
        { model: 'gemini-2.5-flash-native-audio-preview-12-2025', family: 'gemini-2.5-native-audio', thinking: { thinkingBudget: 0 }, language: true, behavior: undefined },
        { model: 'gemini-3.8-live-001', family: 'gemini-3.8-live', thinking: undefined, language: false, behavior: 'BLOCKING' },
        { model: 'gemini-3.8-live-extended-thinking-001', family: 'gemini-3.8-live-extended-thinking', thinking: { thinkingLevel: 'LOW' }, language: false, behavior: 'NON_BLOCKING' },
        { model: 'gemini-3.9-live-preview', family: 'gemini-3-live', thinking: { thinkingLevel: 'MINIMAL' }, language: false, behavior: undefined },
        { model: 'models/gemini-3.5-flash-live', family: 'gemini-3-live', thinking: { thinkingLevel: 'MINIMAL' }, language: false, behavior: undefined },
        { model: 'gemini-2.5-flash-native-audio-latest', family: 'gemini-2.5-native-audio', thinking: { thinkingBudget: 0 }, language: true, behavior: undefined },
    ]
    for (const c of cases) {
        test(c.model, () => {
            const caps = geminiLiveCapabilities(c.model)
            expect(caps.family).toBe(c.family)
            expect(caps.thinkingConfig).toEqual(c.thinking)
            expect(caps.acceptsLanguageCode).toBe(c.language)
            expect(caps.acceptsTranscriptionLanguage).toBe(c.family === 'gemini-3.8-live')
            expect(caps.toolBehavior).toBe(c.behavior)
        })
    }
})

describe('GEMINI_RULES order', () => {
    test('no rule is shadowed by an earlier, shorter prefix', () => {
        GEMINI_RULES.forEach((rule, index) => {
            const shadowing = GEMINI_RULES.slice(0, index).filter((earlier) => rule.prefix.startsWith(earlier.prefix))
            expect(shadowing).toEqual([])
        })
    })

    test('extended thinking rule precedes the plain 3.8 live rule', () => {
        const prefixes = GEMINI_RULES.map((rule) => rule.prefix)
        expect(prefixes.indexOf('gemini-3.8-live-extended-thinking')).toBeLessThan(prefixes.indexOf('gemini-3.8-live'))
        expect(prefixes.at(-1)).toBe('gemini-3.')
    })
})

describe('openAIRealtimeCapabilities', () => {
    const cases: ReadonlyArray<{ model: string; effort: string | undefined }> = [
        { model: 'gpt-realtime-2', effort: 'low' },
        { model: 'gpt-realtime-2.1', effort: 'low' },
        { model: 'gpt-realtime-2.1-mini', effort: 'low' },
        { model: 'gpt-realtime-mini', effort: undefined },
        { model: 'gpt-realtime', effort: undefined },
        { model: 'gpt-realtime-2-2026-03-01', effort: 'low' },
        { model: 'gpt-realtime-2.1-mini-2026-05-01', effort: 'low' },
        { model: 'GPT-Realtime-2', effort: 'low' },
        { model: 'gpt-realtime-2025-08-28', effort: undefined },
        { model: 'gpt-realtime-2024-12-17', effort: undefined },
        { model: 'gpt-realtime-20', effort: undefined },
        { model: 'gpt-realtime-2x', effort: undefined },
    ]
    for (const c of cases) {
        test(c.model, () => {
            expect(openAIRealtimeCapabilities(c.model).reasoningEffort).toBe(c.effort)
        })
    }
})

describe('isGptLiveModel', () => {
    test.each([
        ['gpt-live-1', true],
        ['GPT-Live-1.1', true],
        ['gpt-live-transcribe', false],
        ['gpt-realtime-2.1', false],
        ['gemini-3.8-live', false],
    ])('%s -> %p', (model, expected) => {
        expect(isGptLiveModel(model)).toBe(expected)
    })
})
