import { EndSensitivity, StartSensitivity } from '@google/genai'
import * as openai from '@livekit/agents-plugin-openai'
import * as google from '@livekit/agents-plugin-google'
import { voice } from '@livekit/agents'
import { buildAgentInstructions, buildTimingGuidance } from './agent-instructions.js'
import type { AgentSessionConfig } from './session-config.js'
import type { WorkerConfig } from './config.js'
import { GEMINI_AUDIO_FORWARD_IDLE_TIMEOUT_MS } from './runtime-constants.js'
import { buildInputAudioTranscription } from './transcription.js'
import { geminiLiveCapabilities, openAIRealtimeCapabilities } from './realtime-capabilities.js'

export type RealtimeProvider = 'openai' | 'gemini'

export function supportsContextOnlyInstructions(provider: RealtimeProvider): boolean {
    return provider !== 'gemini'
}

export interface RealtimeModelHandle {
    llm: openai.realtime.RealtimeModel | google.realtime.RealtimeModel
    provider: RealtimeProvider
    model: string
    canGenerateReply: boolean
    /** Whether the input transcription is held to the session language. gemini-3.8-live takes
     * no language code, so its transcript of short replies can come back romanized. */
    pinsInputLanguage: boolean
    sendRealtimeText: (text: string) => boolean
}

export interface RealtimeSessionHandle {
    instructions: string
    realtime: RealtimeModelHandle
    session: voice.AgentSession
}

export function createRealtimeSession(
    sessionConfig: AgentSessionConfig,
    workerConfig: WorkerConfig,
): RealtimeSessionHandle {
    const timingGuidance =
        !supportsContextOnlyInstructions(sessionConfig.provider) &&
        sessionConfig.overtimeAfterSeconds <= 0
            ? buildTimingGuidance(sessionConfig.durationLimitSeconds ?? 0)
            : ''
    const baseInstructions = buildAgentInstructions(sessionConfig.systemPrompt, {
        documentLookup: sessionConfig.kbLookupEnabled,
    })
    const instructions =
        timingGuidance === '' ? baseInstructions : `${baseInstructions}\n\n${timingGuidance}`
    const realtime = createRealtimeModel(
        { ...sessionConfig, systemPrompt: instructions },
        workerConfig,
    )
    const session = new voice.AgentSession({
        llm: realtime.llm,
        ...(realtime.provider === 'gemini'
            ? { forwardAudioIdleTimeout: GEMINI_AUDIO_FORWARD_IDLE_TIMEOUT_MS }
            : {}),
    })
    return { instructions, realtime, session }
}

function geminiStartSensitivity(value: WorkerConfig['geminiStartSensitivity']): StartSensitivity {
    return value === 'high'
        ? StartSensitivity.START_SENSITIVITY_HIGH
        : StartSensitivity.START_SENSITIVITY_LOW
}

function geminiEndSensitivity(value: WorkerConfig['geminiEndSensitivity']): EndSensitivity {
    return value === 'high'
        ? EndSensitivity.END_SENSITIVITY_HIGH
        : EndSensitivity.END_SENSITIVITY_LOW
}

/** Gemini Live validates BCP-47 locale tags; bare ISO-639-1 codes (such as `uk`) close its
 * WebSocket with 1007 before it can produce any audio. */
function geminiLanguage(locale: AgentSessionConfig['locale']): string {
    const locales: Record<AgentSessionConfig['locale'], string> = {
        uk: 'uk-UA',
        en: 'en-US',
        de: 'de-DE',
        es: 'es-ES',
        fr: 'fr-FR',
        it: 'it-IT',
    }
    return locales[locale]
}

function geminiApiKey(): string | undefined {
    // Keep the worker compatible with the aliases already accepted by the AI service and
    // documented in .env.example. Deployments often configure only AI_GEMINI_API_KEY.
    for (const name of ['GEMINI_API_KEY', 'AI_GEMINI_API_KEY', 'GOOGLE_GENAI_API_KEY'] as const) {
        const value = process.env[name]?.trim()
        if (value !== undefined && value !== '') {
            return value
        }
    }
    return undefined
}

export function createRealtimeModel(
    cfg: AgentSessionConfig,
    worker: WorkerConfig,
): RealtimeModelHandle {
    if (cfg.provider === 'gemini') {
        const apiKey = geminiApiKey()
        if (apiKey === undefined) {
            throw new Error(
                'one of GEMINI_API_KEY, AI_GEMINI_API_KEY, or GOOGLE_GENAI_API_KEY is required to create Gemini RealtimeModel',
            )
        }
        const capabilities = geminiLiveCapabilities(cfg.realtimeModel)
        const llm = new google.realtime.RealtimeModel({
            apiKey,
            model: cfg.realtimeModel,
            voice: cfg.realtimeVoice,
            temperature: cfg.temperature,
            // Gemini Live receives its setup together with the WebSocket handshake.  The
            // generic AgentSession instruction update happens afterwards and can be lost
            // when the first generation races that update, leaving an agent-first call
            // with neither a prompt nor a reply.  Supplying it here makes the opening turn
            // part of the initial Live configuration.
            instructions: cfg.systemPrompt,
            // Мова прибита до локалі сесії - той самий захист, що на OpenAI:
            // без неї STT на коротких репліках вигадує мову поза локалізацією.
            ...(capabilities.acceptsLanguageCode ? { language: geminiLanguage(cfg.locale) } : {}),
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            ...(capabilities.thinkingConfig === undefined
                ? {}
                : { thinkingConfig: capabilities.thinkingConfig }),
            ...(capabilities.toolBehavior === undefined
                ? {}
                : { toolBehavior: capabilities.toolBehavior }),
            // Gemini's own detector is materially better at streaming transcription than a
            // local VAD, especially across quiet Ukrainian syllables. Its activity must
            // retain the default interruption behaviour: if a server endpoint is premature
            // and the manager keeps talking, Gemini has to cancel that reply and accept the
            // continuing speech instead of getting stuck in a text-only generation.
            realtimeInputConfig: {
                automaticActivityDetection: {
                    silenceDurationMs: Math.max(cfg.vadSilenceMs, worker.geminiMinSilenceMs),
                    prefixPaddingMs: cfg.vadPrefixPaddingMs,
                    startOfSpeechSensitivity: geminiStartSensitivity(
                        worker.geminiStartSensitivity,
                    ),
                    endOfSpeechSensitivity: geminiEndSensitivity(worker.geminiEndSensitivity),
                },
            },
            contextWindowCompression: {
                slidingWindow: {},
                triggerTokens: String(worker.geminiContextTriggerTokens),
            },
        })
        return {
            llm,
            provider: 'gemini',
            model: cfg.realtimeModel,
            canGenerateReply: llm.capabilities.midSessionChatCtxUpdate === true,
            pinsInputLanguage: capabilities.acceptsLanguageCode,
            sendRealtimeText: (text: string): boolean => llm.sendRealtimeText(text),
        }
    }
    const apiKey = process.env['OPENAI_API_KEY']
    if (apiKey === undefined || apiKey.trim() === '') {
        throw new Error('OPENAI_API_KEY is required to create RealtimeModel')
    }

    const reasoningEffort = openAIRealtimeCapabilities(cfg.realtimeModel).reasoningEffort
    return { llm: new openai.realtime.RealtimeModel({
        apiKey,
        ...(reasoningEffort === undefined ? {} : { reasoning: { effort: reasoningEffort } }),
        model: cfg.realtimeModel,
        voice: cfg.realtimeVoice,
        temperature: cfg.temperature,
        speed: cfg.speed,
        // Мова транскрипції прибита до локалі сесії. Дефолт плагіна лишає її на
        // авто-визначення, і STT на коротких репліках вигадує мову поза локалізацією.
        inputAudioTranscription: buildInputAudioTranscription(cfg.locale, cfg.transcribeModel),
        // Гарнітура/мікрофон ноутбука: пригнічений фоновий шум - менше приводів для
        // галюцинацій STT у паузах.
        inputAudioNoiseReduction: { type: 'near_field' },
        turnDetection: {
            type: 'server_vad',
            prefix_padding_ms: cfg.vadPrefixPaddingMs,
            silence_duration_ms: cfg.vadSilenceMs,
        },
    }), provider: 'openai', model: cfg.realtimeModel, canGenerateReply: true, pinsInputLanguage: true, sendRealtimeText: (): boolean => false }
}
