import type { voice } from '@livekit/agents'
import type { WorkerConfig } from './config.js'
import type { RealtimeModelHandle } from './realtime-model.js'
import type { AgentSessionConfig } from './session-config.js'

/** `openai` (Realtime and GPT-Live) and `gemini` are built in; the host may register its own. */
export type RealtimeProvider = 'openai' | 'gemini' | (string & {})

/**
 * What a custom provider hands to the runtime. Only `llm` is required: everything else defaults to
 * the behaviour of a regular speech-to-speech model.
 */
export interface CustomModel {
    /** A realtime (speech-to-speech) model, or a text LLM when `sessionOptions` supplies STT and TTS. */
    llm: NonNullable<voice.AgentSessionOptions['llm']>
    /** Extra AgentSession options, for example `{ stt, tts, vad }` of a cascaded pipeline. */
    sessionOptions?: Partial<voice.AgentSessionOptions>
    handle?: Partial<Omit<RealtimeModelHandle, 'llm' | 'provider' | 'model'>>
}

/** `config.systemPrompt` already contains the call guidance of the runtime: use it as instructions. */
export type RealtimeModelFactory = (config: AgentSessionConfig, worker: WorkerConfig) => CustomModel

const BUILT_IN: ReadonlySet<string> = new Set(['openai', 'gemini'])
const factories = new Map<string, RealtimeModelFactory>()

/**
 * Adds a voice provider, or replaces a built-in one. Call it at module level of the agent entry
 * file: every call runs in its own process that imports that file.
 */
export function registerRealtimeProvider(name: string, factory: RealtimeModelFactory): void {
    if (name.trim() === '') {
        throw new Error('realtime provider name is required')
    }
    factories.set(name, factory)
}

export function unregisterRealtimeProvider(name: string): void {
    factories.delete(name)
}

export function realtimeProviderFactory(name: string): RealtimeModelFactory | undefined {
    return factories.get(name)
}

export function isKnownProvider(name: string): boolean {
    return BUILT_IN.has(name) || factories.has(name)
}
