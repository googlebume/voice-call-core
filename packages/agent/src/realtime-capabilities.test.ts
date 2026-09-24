import { describe, expect, test } from 'bun:test'
import { geminiLiveCapabilities, openAIRealtimeCapabilities } from './realtime-capabilities.js'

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
        { model: 'gemini-2.5-flash-native-audio-latest', family: 'gemini-2.5-native-audio', thinking: { thinkingBudget: 0 }, language: true, behavior: undefined },
    ]
    for (const c of cases) {
        test(c.model, () => {
            const caps = geminiLiveCapabilities(c.model)
            expect(caps.family).toBe(c.family)
            expect(caps.thinkingConfig).toEqual(c.thinking)
            expect(caps.acceptsLanguageCode).toBe(c.language)
            expect(caps.toolBehavior).toBe(c.behavior)
        })
    }
})

describe('openAIRealtimeCapabilities', () => {
    const cases: ReadonlyArray<{ model: string; effort: string | undefined }> = [
        { model: 'gpt-realtime-2', effort: 'low' },
        { model: 'gpt-realtime-2.1', effort: 'low' },
        { model: 'gpt-realtime-2.1-mini', effort: 'low' },
        { model: 'gpt-realtime-mini', effort: undefined },
        { model: 'gpt-realtime', effort: undefined },
    ]
    for (const c of cases) {
        test(c.model, () => {
            expect(openAIRealtimeCapabilities(c.model).reasoningEffort).toBe(c.effort)
        })
    }
})
