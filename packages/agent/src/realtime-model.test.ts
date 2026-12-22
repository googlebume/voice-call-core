import { afterEach, describe, expect, test } from 'bun:test'
import { initializeLogger } from '../node_modules/@livekit/agents/dist/log.js'
import {
    createRealtimeModel,
    createRealtimeSession,
    TrackedGPTLiveModel,
} from './realtime-model.js'
import type { AgentSessionConfig } from './session-config.js'
import type { WorkerConfig } from './config.js'

const baseConfig: AgentSessionConfig = {
    sessionId: 's1',
    profile: 'counterpart',
    channel: 'browser',
    locale: 'uk',
    followSpokenLanguage: false,
    systemPrompt: 'prompt',
    realtimeModel: 'gpt-realtime-2',
    provider: 'openai',
    transcribeModel: 'gpt-4o-mini-transcribe',
    realtimeVoice: 'marin',
    liveBackendModel: '',
    liveBackendReasoningEffort: '',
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
    overtimeAfterSeconds: 0,
    endBySeconds: 0,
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

const baseWorker: WorkerConfig = {
    coreUrl: 'http://localhost:6014',
    internalToken: 'a'.repeat(32),
    realtimeModelFallback: 'gpt-realtime-2',
    transcribeModelFallback: 'gpt-4o-mini-transcribe',
    defaultVoice: 'marin',
    temperature: 0.8,
    speed: 1.0,
    vadSilenceMs: 500,
    vadPrefixPaddingMs: 300,
    geminiStartSensitivity: 'low',
    geminiEndSensitivity: 'low',
    geminiMinSilenceMs: 1_500,
    geminiContextTriggerTokens: 16_000,
    httpPort: 6026,
    idleProcesses: 1,
    loadThreshold: 0.75,
    requestTimeoutMs: 10_000,
    kbLookupTimeoutMs: 1200,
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
        const handle = createRealtimeModel(baseConfig, baseWorker)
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

    test('uses Gemini server activity boundaries for streaming transcription', () => {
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
        }, baseWorker)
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
                silenceDurationMs: 1_500,
                prefixPaddingMs: 250,
                startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
                endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
            },
        })
        expect(options['contextWindowCompression']).toEqual({
            slidingWindow: {},
            triggerTokens: '16000',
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
        }, baseWorker)
        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}

        expect(options['thinkingConfig']).toEqual({ thinkingLevel: 'MINIMAL' })
    })

    test('a session that follows the spoken language leaves the 3.8 recognizer free', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'
        const handle = createRealtimeModel({
            ...baseConfig,
            provider: 'gemini',
            realtimeModel: 'gemini-3.8-live',
            followSpokenLanguage: true,
        }, baseWorker)
        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}

        expect(options['inputAudioTranscription']).toEqual({})
    })

    test('omits thinking and language for gemini-3.8-live and blocks on tools', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'
        const handle = createRealtimeModel({
            ...baseConfig,
            provider: 'gemini',
            realtimeModel: 'gemini-3.8-live',
        }, baseWorker)
        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}

        expect(options['thinkingConfig']).toBeUndefined()
        expect(options['language']).toBeUndefined()
        // The recognizer still gets the session language, or it guesses one per phrase.
        expect(options['inputAudioTranscription']).toEqual({ languageCodes: ['uk-UA'] })
        expect(options['toolBehavior']).toBe('BLOCKING')
        expect(handle.pinsInputLanguage).toBe(false)
        // Silence prompts and the greeting rely on generateReply.
        expect(handle.canGenerateReply).toBe(true)
    })

    test('pins the input language where the model accepts a language code', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'
        process.env['OPENAI_API_KEY'] = 'test-openai-key'
        const gemini31 = createRealtimeModel({
            ...baseConfig,
            provider: 'gemini',
            realtimeModel: 'gemini-3.1-flash-live-preview',
        }, baseWorker)
        const openai = createRealtimeModel(baseConfig, baseWorker)

        expect(gemini31.pinsInputLanguage).toBe(true)
        // Since @livekit/agents-plugin-google 1.9 Gemini 3.1 takes generateReply as a content turn.
        expect(gemini31.canGenerateReply).toBe(true)
        expect(openai.pinsInputLanguage).toBe(true)
    })

    test('lets OpenAI and Gemini recognize other spoken languages in a new interview', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['OPENAI_API_KEY'] = 'test-openai-key'
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'
        const config = { ...baseConfig, profile: 'interview', followSpokenLanguage: true } as const
        const openai = createRealtimeModel(config, baseWorker)
        const gemini = createRealtimeModel({
            ...config,
            provider: 'gemini',
            realtimeModel: 'gemini-3.1-flash-live-preview',
        }, baseWorker)

        const openaiOptions = (openai.llm as { _options?: Record<string, unknown> })._options
        const geminiOptions = (gemini.llm as { _options?: Record<string, unknown> })._options
        expect(openaiOptions?.['inputAudioTranscription']).toEqual({ model: config.transcribeModel })
        expect(geminiOptions?.['language']).toBeUndefined()
        expect(openai.pinsInputLanguage).toBe(false)
        expect(gemini.pinsInputLanguage).toBe(false)
    })

    test('uses a low thinking level and async tools for gemini-3.8-live-extended-thinking', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'
        const handle = createRealtimeModel({
            ...baseConfig,
            provider: 'gemini',
            realtimeModel: 'gemini-3.8-live-extended-thinking',
        }, baseWorker)
        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}

        expect(options['thinkingConfig']).toEqual({ thinkingLevel: 'LOW' })
        expect(options['language']).toBeUndefined()
        expect(options['toolBehavior']).toBe('NON_BLOCKING')
    })

    test('sends low reasoning effort to gpt-realtime-2 models only', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['OPENAI_API_KEY'] = 'test-openai-key'
        const cases: ReadonlyArray<{ model: string; reasoning: unknown }> = [
            { model: 'gpt-realtime-2.1', reasoning: { effort: 'low' } },
            { model: 'gpt-realtime-2.1-mini', reasoning: { effort: 'low' } },
            { model: 'gpt-realtime-mini', reasoning: undefined },
            { model: 'gpt-realtime-2025-08-28', reasoning: undefined },
        ]
        for (const { model, reasoning } of cases) {
            const handle = createRealtimeModel({ ...baseConfig, realtimeModel: model }, baseWorker)
            const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}
            expect(options['reasoning']).toEqual(reasoning)
        }
    })

    test('keeps a long Gemini utterance open across natural pauses', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'
        const handle = createRealtimeModel({
            ...baseConfig,
            provider: 'gemini',
            realtimeModel: 'gemini-live-2.5-flash-preview',
            vadSilenceMs: 350,
        }, baseWorker)
        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}
        const input = options['realtimeInputConfig'] as {
            automaticActivityDetection: { silenceDurationMs: number }
        }

        expect(input.automaticActivityDetection.silenceDurationMs).toBe(1_500)
    })

    test('maps different locales to different Gemini language codes', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'

        const uk = createRealtimeModel({
            ...baseConfig,
            provider: 'gemini',
            realtimeModel: 'gemini-live-2.5-flash-preview',
            locale: 'uk',
        }, baseWorker)
        const de = createRealtimeModel({
            ...baseConfig,
            provider: 'gemini',
            realtimeModel: 'gemini-live-2.5-flash-preview',
            locale: 'de',
        }, baseWorker)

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
        }, baseWorker)

        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}
        expect(options['apiKey']).toBe('test-gemini-alias-key')
    })

    test('throws clear error when GEMINI_API_KEY is missing', () => {
        expect(() =>
            createRealtimeModel({
                ...baseConfig,
                provider: 'gemini',
                realtimeModel: 'gemini-live-2.5-flash-preview',
            }, baseWorker),
        ).toThrow('one of GEMINI_API_KEY, AI_GEMINI_API_KEY, or GOOGLE_GENAI_API_KEY is required')
    })

    test('default Gemini configuration sets LOW start and end of speech sensitivity', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'
        const handle = createRealtimeModel(
            { ...baseConfig, provider: 'gemini', realtimeModel: 'gemini-live-2.5-flash-preview' },
            baseWorker,
        )
        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}
        const input = options['realtimeInputConfig'] as {
            automaticActivityDetection: {
                startOfSpeechSensitivity: string
                endOfSpeechSensitivity: string
            }
        }

        expect(input.automaticActivityDetection.startOfSpeechSensitivity).toBe(
            'START_SENSITIVITY_LOW',
        )
        expect(input.automaticActivityDetection.endOfSpeechSensitivity).toBe(
            'END_SENSITIVITY_LOW',
        )
    })

    test('geminiStartSensitivity=high returns START_SENSITIVITY_HIGH', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'
        const handle = createRealtimeModel(
            { ...baseConfig, provider: 'gemini', realtimeModel: 'gemini-live-2.5-flash-preview' },
            { ...baseWorker, geminiStartSensitivity: 'high' },
        )
        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}
        const input = options['realtimeInputConfig'] as {
            automaticActivityDetection: { startOfSpeechSensitivity: string }
        }

        expect(input.automaticActivityDetection.startOfSpeechSensitivity).toBe(
            'START_SENSITIVITY_HIGH',
        )
    })

    test('silenceDurationMs is the max of the persona VAD value and geminiMinSilenceMs', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'

        const short = createRealtimeModel(
            {
                ...baseConfig,
                provider: 'gemini',
                realtimeModel: 'gemini-live-2.5-flash-preview',
                vadSilenceMs: 500,
            },
            baseWorker,
        )
        const long = createRealtimeModel(
            {
                ...baseConfig,
                provider: 'gemini',
                realtimeModel: 'gemini-live-2.5-flash-preview',
                vadSilenceMs: 2_000,
            },
            baseWorker,
        )

        const shortOptions = (short.llm as { _options?: Record<string, unknown> })._options ?? {}
        const longOptions = (long.llm as { _options?: Record<string, unknown> })._options ?? {}
        const shortInput = shortOptions['realtimeInputConfig'] as {
            automaticActivityDetection: { silenceDurationMs: number }
        }
        const longInput = longOptions['realtimeInputConfig'] as {
            automaticActivityDetection: { silenceDurationMs: number }
        }

        expect(shortInput.automaticActivityDetection.silenceDurationMs).toBe(1_500)
        expect(longInput.automaticActivityDetection.silenceDurationMs).toBe(2_000)
    })

    test('contextWindowCompression is passed with slidingWindow and string triggerTokens', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'
        const handle = createRealtimeModel(
            { ...baseConfig, provider: 'gemini', realtimeModel: 'gemini-live-2.5-flash-preview' },
            { ...baseWorker, geminiContextTriggerTokens: 20_000 },
        )
        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}

        expect(options['contextWindowCompression']).toEqual({
            slidingWindow: {},
            triggerTokens: '20000',
        })
    })

    test('the OpenAI branch does not receive any Gemini field', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['OPENAI_API_KEY'] = 'test-openai-key'
        const handle = createRealtimeModel(baseConfig, baseWorker)
        const options = (handle.llm as { _options?: Record<string, unknown> })._options ?? {}

        expect(options['realtimeInputConfig']).toBeUndefined()
        expect(options['contextWindowCompression']).toBeUndefined()
    })
})

describe('createRealtimeSession instructions', () => {
    test('adds the document lookup guidance only when the session can look documents up', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['GEMINI_API_KEY'] = 'test-gemini-key'
        const config = { ...baseConfig, provider: 'gemini' as const, realtimeModel: 'gemini-3.8-live' }

        const withLookup = createRealtimeSession({ ...config, kbLookupEnabled: true }, baseWorker)
        const withoutLookup = createRealtimeSession(config, baseWorker)

        expect(withLookup.instructions).toContain('## Your documents')
        expect(withoutLookup.instructions).not.toContain('## Your documents')
    })
})

describe('createRealtimeModel for GPT-Live', () => {
    const gptLive: AgentSessionConfig = {
        ...baseConfig,
        realtimeModel: 'gpt-live-1',
        realtimeVoice: 'cedar',
        liveBackendModel: 'gpt-5.6-luna',
        liveBackendReasoningEffort: 'low',
    }

    test('builds a full-duplex model with its backend Responses model', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['OPENAI_API_KEY'] = 'test-openai-key'
        const handle = createRealtimeModel(gptLive, baseWorker)

        expect(handle.llm).toBeInstanceOf(TrackedGPTLiveModel)
        const options = (handle.llm as TrackedGPTLiveModel)._opts
        expect(options.model).toBe('gpt-live-1')
        expect(options.voice).toBe('cedar')
        expect(options.delegation).toBe('responses')
        expect(options.responsesOptions).toEqual({
            instructions: expect.stringContaining('You are the backend of a voice call'),
            model: 'gpt-5.6-luna',
            reasoning: { effort: 'low' },
        })
        expect(handle.provider).toBe('openai')
        expect(handle.canGenerateReply).toBe(true)
        expect(handle.pinsInputLanguage).toBe(false)
    })

    test('leaves the backend to the plugin default when the config names none', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['OPENAI_API_KEY'] = 'test-openai-key'
        const handle = createRealtimeModel(
            { ...gptLive, liveBackendModel: '', liveBackendReasoningEffort: 'turbo' },
            baseWorker,
        )

        expect((handle.llm as TrackedGPTLiveModel)._opts.responsesOptions).toEqual({
            instructions: expect.stringContaining('You are the backend of a voice call'),
        })
    })

    test('delegates multilingual interview endings using the brief outcomes', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['OPENAI_API_KEY'] = 'test-openai-key'
        const handle = createRealtimeModel(
            { ...gptLive, profile: 'interview', followSpokenLanguage: true },
            baseWorker,
        )

        const instructions = (handle.llm as TrackedGPTLiveModel)._opts.responsesOptions?.instructions
        expect(instructions).toContain('in any language')
        expect(instructions).toContain('complete')
        expect(instructions).toContain('not_enough_data')
    })

    test('muting before the live session exists is a no-op', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['OPENAI_API_KEY'] = 'test-openai-key'
        const handle = createRealtimeModel(gptLive, baseWorker)

        expect(() => handle.setInputMuted(true)).not.toThrow()
    })

    test('a Realtime API model keeps the Realtime plugin', () => {
        initializeLogger({ pretty: false, level: 'silent' })
        process.env['OPENAI_API_KEY'] = 'test-openai-key'
        const handle = createRealtimeModel(baseConfig, baseWorker)

        expect(handle.llm).not.toBeInstanceOf(TrackedGPTLiveModel)
    })
})

describe('TrackedGPTLiveModel transcript timing', () => {
    test('forwards the session start and timed fragments of both speakers', async () => {
        initializeLogger({ pretty: false, level: 'silent' })
        const model = new TrackedGPTLiveModel({ apiKey: 'test-openai-key' })
        const events: string[] = []
        model.subscribeTranscriptTiming({
            onSessionStarted: () => events.push('started'),
            onDelta: (speaker, delta) => events.push(`${speaker}:${delta.text}@${delta.startMs}-${delta.endMs}`),
        })
        const session = model.session()
        session.emit('openai_server_event_received', { type: 'session.started', session: { id: 'live_1' } })
        session.emit('openai_server_event_received', {
            type: 'session.input_transcript.delta',
            delta: 'Алло',
            start_ms: 6_000,
            end_ms: 6_500,
        })
        session.emit('openai_server_event_received', { type: 'session.output_transcript.delta', delta: 'Слухаю' })

        expect(events).toEqual(['started', 'user:Алло@6000-6500', 'agent:Слухаю@null-null'])
        await session.close()
    })
})
