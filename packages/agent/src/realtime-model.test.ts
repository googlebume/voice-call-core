import { afterEach, describe, expect, test } from 'bun:test'
import { initializeLogger } from '../node_modules/@livekit/agents/dist/log.js'
import { createRealtimeModel } from './realtime-model.js'
import type { AgentSessionConfig } from './session-config.js'

const baseConfig: AgentSessionConfig = {
    sessionId: 's1',
    locale: 'uk',
    systemPrompt: 'prompt',
    realtimeModel: 'gpt-realtime-2',
    provider: 'openai',
    transcribeModel: 'gpt-4o-mini-transcribe',
    realtimeVoice: 'marin',
    temperature: 0.8,
    speed: 1.1,
    vadSilenceMs: 500,
    vadPrefixPaddingMs: 300,
    durationLimitSeconds: null,
    greetingMode: 'agent_first',
    kbLookupEnabled: false,
    kbLookupMaxCalls: 4,
    softMinSeconds: 240,
    softMaxSeconds: 480,
    wrapUpAfterSeconds: 0,
    hardStopSeconds: 0,
    isResume: false,
    resumeCount: 0,
    awaySeconds: 0,
    turnIndexBase: 0,
    transcriptOffsetBaseMs: 0,
    remainingSeconds: 0,
    absenceGraceSeconds: 25,
    history: [],
    previousResumeLines: [],
}

afterEach(() => {
    process.env['OPENAI_API_KEY'] = 'test-openai-key'
    delete process.env['GEMINI_API_KEY']
    delete process.env['AI_GEMINI_API_KEY']
    delete process.env['GOOGLE_GENAI_API_KEY']
})

describe('createRealtimeModel', () => {
    test('keeps OpenAI realtime options unchanged', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['OPENAI_API_KEY'] = 'test-openai-key'
        const handle = createRealtimeModel(baseConfig)
        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}

        expect(handle.provider).toBe('openai')
        expect(handle.model).toBe('gpt-realtime-2')
        expect(options['model']).toBe('gpt-realtime-2')
        expect(options['voice']).toBe('marin')
        expect(options['temperature']).toBe(0.8)
        expect(options['speed']).toBe(1.1)
        expect(options['inputAudioNoiseReduction']).toEqual({ type: 'near_field' })
        expect(options['turnDetection']).toEqual({
            type: 'server_vad',
            prefix_padding_ms: 300,
            silence_duration_ms: 500,
        })
        expect(options['inputAudioTranscription']).toMatchObject({
            language: 'uk',
            model: 'gpt-4o-mini-transcribe',
        })
    })

    test('passes Gemini language and VAD from persona config', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'
        const handle = createRealtimeModel({
            ...baseConfig,
            provider: 'gemini',
            realtimeModel: 'gemini-live-2.5-flash-preview',
            realtimeVoice: 'Zephyr',
            transcribeModel: '',
            vadSilenceMs: 700,
            vadPrefixPaddingMs: 250,
        })
        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}

        expect(handle.provider).toBe('gemini')
        expect(handle.model).toBe('gemini-live-2.5-flash-preview')
        expect(options['model']).toBe('gemini-live-2.5-flash-preview')
        expect(options['voice']).toBe('Zephyr')
        expect(options['temperature']).toBe(0.8)
        expect(options['instructions']).toBe('prompt')
        expect(options['language']).toBe('uk-UA')
        expect(options['inputAudioTranscription']).toEqual({})
        expect(options['outputAudioTranscription']).toEqual({})
        expect(options['realtimeInputConfig']).toEqual({
            automaticActivityDetection: {
                silenceDurationMs: 700,
                prefixPaddingMs: 250,
                endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
            },
        })
        expect(options['thinkingConfig']).toEqual({ thinkingBudget: 0 })
        expect(options['speed']).toBeUndefined()
        expect(options['inputAudioNoiseReduction']).toBeUndefined()
        expect(options['turnDetection']).toBeUndefined()
    })

    test('asks a Gemini 3.x live model for the minimal thinking level instead of a budget', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'
        const handle = createRealtimeModel({
            ...baseConfig,
            provider: 'gemini',
            realtimeModel: 'gemini-3.1-flash-native-audio-preview',
        })
        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}

        expect(options['thinkingConfig']).toEqual({ thinkingLevel: 'MINIMAL' })
    })

    test('maps different locales to different Gemini language codes', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'

        const uk = createRealtimeModel({
            ...baseConfig,
            provider: 'gemini',
            realtimeModel: 'gemini-live-2.5-flash-preview',
            locale: 'uk',
        })
        const de = createRealtimeModel({
            ...baseConfig,
            provider: 'gemini',
            realtimeModel: 'gemini-live-2.5-flash-preview',
            locale: 'de',
        })

        const ukOpts = (uk.llm as { _options?: Record<string, unknown> })._options ?? {}
        const deOpts = (de.llm as { _options?: Record<string, unknown> })._options ?? {}
        expect(ukOpts['language']).toBe('uk-UA')
        expect(deOpts['language']).toBe('de-DE')
    })

    test('accepts the documented AI_GEMINI_API_KEY alias', () => {
        process.env['AI_GEMINI_API_KEY'] = 'test-gemini-alias-key'
        const handle = createRealtimeModel({
            ...baseConfig,
            provider: 'gemini',
            realtimeModel: 'gemini-live-2.5-flash-preview',
        })

        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}
        expect(options['apiKey']).toBe('test-gemini-alias-key')
    })

    test('throws clear error when GEMINI_API_KEY is missing', () => {
        expect(() =>
            createRealtimeModel({
                ...baseConfig,
                provider: 'gemini',
                realtimeModel: 'gemini-live-2.5-flash-preview',
            }),
        ).toThrow('one of GEMINI_API_KEY, AI_GEMINI_API_KEY, or GOOGLE_GENAI_API_KEY is required')
    })
})
