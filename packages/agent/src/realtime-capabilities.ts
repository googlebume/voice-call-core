import { Behavior, ThinkingLevel, type ThinkingConfig } from '@google/genai'

export type OpenAIReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'

export interface GeminiLiveCapabilities {
    family: 'gemini-3.8-live-extended-thinking' | 'gemini-3.8-live' | 'gemini-3.1-live' | 'gemini-2.5-native-audio'
    thinkingConfig: ThinkingConfig | undefined
    acceptsLanguageCode: boolean
    toolBehavior: Behavior | undefined
}

export interface OpenAIRealtimeCapabilities {
    family: 'gpt-realtime-2' | 'gpt-realtime-legacy'
    reasoningEffort: OpenAIReasoningEffort | undefined
}

interface GeminiRule {
    prefix: string
    capabilities: GeminiLiveCapabilities
}

const GEMINI_RULES: readonly GeminiRule[] = [
    {
        prefix: 'gemini-3.8-live-extended-thinking',
        capabilities: {
            family: 'gemini-3.8-live-extended-thinking',
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            acceptsLanguageCode: false,
            toolBehavior: Behavior.NON_BLOCKING,
        },
    },
    {
        prefix: 'gemini-3.8-live',
        capabilities: {
            family: 'gemini-3.8-live',
            thinkingConfig: undefined,
            acceptsLanguageCode: false,
            toolBehavior: Behavior.BLOCKING,
        },
    },
    {
        prefix: 'gemini-3.1-flash',
        capabilities: {
            family: 'gemini-3.1-live',
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            acceptsLanguageCode: true,
            toolBehavior: undefined,
        },
    },
]

const GEMINI_DEFAULT: GeminiLiveCapabilities = {
    family: 'gemini-2.5-native-audio',
    thinkingConfig: { thinkingBudget: 0 },
    acceptsLanguageCode: true,
    toolBehavior: undefined,
}

export function geminiLiveCapabilities(model: string): GeminiLiveCapabilities {
    const normalized = model.trim().toLowerCase().replace(/^models\//, '')
    const rule = GEMINI_RULES.find((candidate) => normalized.startsWith(candidate.prefix))
    return rule === undefined ? GEMINI_DEFAULT : rule.capabilities
}

export function openAIRealtimeCapabilities(model: string): OpenAIRealtimeCapabilities {
    const normalized = model.trim().toLowerCase()
    return normalized.startsWith('gpt-realtime-2')
        ? { family: 'gpt-realtime-2', reasoningEffort: 'low' }
        : { family: 'gpt-realtime-legacy', reasoningEffort: undefined }
}
