import * as openai from '@livekit/agents-plugin-openai'
import * as google from '@livekit/agents-plugin-google'
import type { AgentSessionConfig } from './session-config.js'
import { buildInputAudioTranscription } from './transcription.js'

export type RealtimeProvider = 'openai' | 'gemini'

export interface RealtimeModelHandle {
    llm: openai.realtime.RealtimeModel | google.realtime.RealtimeModel
    provider: RealtimeProvider
    model: string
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

export function createRealtimeModel(cfg: AgentSessionConfig): RealtimeModelHandle {
    if (cfg.provider === 'gemini') {
        const apiKey = geminiApiKey()
        if (apiKey === undefined) {
            throw new Error(
                'one of GEMINI_API_KEY, AI_GEMINI_API_KEY, or GOOGLE_GENAI_API_KEY is required to create Gemini RealtimeModel',
            )
        }
        return {
            llm: new google.realtime.RealtimeModel({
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
                language: geminiLanguage(cfg.locale),
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                realtimeInputConfig: {
                    automaticActivityDetection: {
                        silenceDurationMs: cfg.vadSilenceMs,
                        prefixPaddingMs: cfg.vadPrefixPaddingMs,
                    },
                },
            }),
            provider: 'gemini',
            model: cfg.realtimeModel,
        }
    }
    const apiKey = process.env['OPENAI_API_KEY']
    if (apiKey === undefined || apiKey.trim() === '') {
        throw new Error('OPENAI_API_KEY is required to create RealtimeModel')
    }

    return { llm: new openai.realtime.RealtimeModel({
        apiKey,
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
    }), provider: 'openai', model: cfg.realtimeModel }
}
