import { Behavior, ThinkingLevel, type ThinkingConfig } from '@google/genai'

export const VOICE_REASONING_EFFORT = 'low'

export type VoiceReasoningEffort = typeof VOICE_REASONING_EFFORT

export interface GeminiLiveCapabilities {
    family: 'gemini-3.8-live-extended-thinking' | 'gemini-3.8-live' | 'gemini-3.1-live' | 'gemini-3-live' | 'gemini-2.5-native-audio'
    thinkingConfig: ThinkingConfig | undefined
    acceptsLanguageCode: boolean
    // Whether the input transcription takes a language hint of its own (checked against the
    // live API per family). Without one the recognizer guesses the language of every short
    // phrase, and a Ukrainian "Так, є" comes back as Polish, Spanish or romanized text.
    acceptsTranscriptionLanguage: boolean
    toolBehavior: Behavior | undefined
}

export interface OpenAIRealtimeCapabilities {
    family: 'gpt-realtime-2' | 'gpt-realtime-legacy'
    reasoningEffort: VoiceReasoningEffort | undefined
}

export interface GeminiRule {
    prefix: string
    capabilities: GeminiLiveCapabilities
}

export const GEMINI_RULES: readonly GeminiRule[] = [
    {
        prefix: 'gemini-3.8-live-extended-thinking',
        capabilities: {
            family: 'gemini-3.8-live-extended-thinking',
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            acceptsLanguageCode: false,
            acceptsTranscriptionLanguage: false,
            toolBehavior: Behavior.NON_BLOCKING,
        },
    },
    {
        prefix: 'gemini-3.8-live',
        capabilities: {
            family: 'gemini-3.8-live',
            thinkingConfig: undefined,
            acceptsLanguageCode: false,
            acceptsTranscriptionLanguage: true,
            toolBehavior: Behavior.BLOCKING,
        },
    },
    {
        prefix: 'gemini-3.1-flash',
        capabilities: {
            family: 'gemini-3.1-live',
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            acceptsLanguageCode: true,
            acceptsTranscriptionLanguage: false,
            toolBehavior: undefined,
        },
    },
    {
        prefix: 'gemini-3.',
        capabilities: {
            family: 'gemini-3-live',
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            acceptsLanguageCode: false,
            acceptsTranscriptionLanguage: false,
            toolBehavior: undefined,
        },
    },
]

const GEMINI_DEFAULT: GeminiLiveCapabilities = {
    family: 'gemini-2.5-native-audio',
    thinkingConfig: { thinkingBudget: 0 },
    acceptsLanguageCode: true,
    acceptsTranscriptionLanguage: false,
    toolBehavior: undefined,
}

export function geminiLiveCapabilities(model: string): GeminiLiveCapabilities {
    const normalized = model.trim().toLowerCase().replace(/^models\//, '')
    const rule = GEMINI_RULES.find((candidate) => normalized.startsWith(candidate.prefix))
    return rule === undefined ? GEMINI_DEFAULT : rule.capabilities
}

const GPT_REALTIME_2 = /^gpt-realtime-2(\.\d+)?(-mini)?(-|$)/
const GPT_REALTIME_DATED = /^gpt-realtime-\d{4}-/

export function openAIRealtimeCapabilities(model: string): OpenAIRealtimeCapabilities {
    const normalized = model.trim().toLowerCase()
    return GPT_REALTIME_2.test(normalized) && !GPT_REALTIME_DATED.test(normalized)
        ? { family: 'gpt-realtime-2', reasoningEffort: VOICE_REASONING_EFFORT }
        : { family: 'gpt-realtime-legacy', reasoningEffort: undefined }
}

// GPT-Live is a full-duplex model on its own WebSocket protocol, not a Realtime API model:
// it takes no temperature, speed, VAD or transcription settings, and its tools run on a
// backend Responses model. gpt-live-transcribe is a transcription model, not a voice.
const GPT_LIVE = /^gpt-live-\d/

export function isGptLiveModel(model: string): boolean {
    return GPT_LIVE.test(model.trim().toLowerCase())
}
