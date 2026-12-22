import type { SessionBackend } from './session-config.js'

export interface WorkerConfig {
    /** Replaces the HTTP API of the voice core server; `coreUrl` and `internalToken` are unused then. */
    backend?: SessionBackend
    coreUrl: string
    internalToken: string
    realtimeModelFallback: string
    transcribeModelFallback: string
    defaultVoice: string
    temperature: number
    speed: number
    vadSilenceMs: number
    vadPrefixPaddingMs: number
    geminiStartSensitivity: 'high' | 'low'
    geminiEndSensitivity: 'high' | 'low'
    geminiMinSilenceMs: number
    geminiContextTriggerTokens: number
    httpPort: number
    idleProcesses: number
    loadThreshold: number
    maxConcurrentJobs: number | null
    requestTimeoutMs: number
    kbLookupTimeoutMs: number
    userSilenceMs: number
    userSilenceMaxPrompts: number
}

function readRequired(name: string, missing: string[]): string {
    const value = process.env[name]
    if (value === undefined || value.trim() === '') {
        missing.push(name)
        return ''
    }
    return value.trim()
}

function readNumber(name: string, fallback: number, missing: string[]): number {
    const raw = process.env[name]
    if (raw === undefined || raw.trim() === '') {
        return fallback
    }
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) {
        missing.push(`${name} (not a number)`)
        return fallback
    }
    return parsed
}

function readMaxConcurrentJobs(name: string, missing: string[]): number | null {
    const raw = process.env[name]?.trim() ?? ''
    if (raw === '') {
        return null
    }
    const parsed = Number(raw)
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(parsed)) {
        missing.push(`${name} (must be empty, 0 or an integer >= 1)`)
        return null
    }
    return parsed === 0 ? null : parsed
}

function readSensitivity(name: string, fallback: 'high' | 'low'): 'high' | 'low' {
    const raw = process.env[name]?.trim().toLowerCase()
    return raw === 'high' || raw === 'low' ? raw : fallback
}

export interface LoadConfigOptions {
    backend?: SessionBackend
}

export function loadConfig(options: LoadConfigOptions = {}): WorkerConfig {
    const missing: string[] = []

    readRequired('LIVEKIT_URL', missing)
    readRequired('LIVEKIT_API_KEY', missing)
    readRequired('LIVEKIT_API_SECRET', missing)
    readRequired('LIVEKIT_AGENT_NAME', missing)

    // Provider keys are checked when a call of that provider starts, so a Gemini-only host does not
    // need an OpenAI key.
    const usesHttp = options.backend === undefined
    const coreUrl = usesHttp ? readRequired('VOICE_CORE_URL', missing) : ''
    const internalToken = usesHttp ? readRequired('VOICE_CORE_INTERNAL_TOKEN', missing) : ''
    const realtimeModelFallback = process.env['OPENAI_REALTIME_MODEL']?.trim() || 'gpt-realtime-2.1'
    const transcribeModelFallback =
        process.env['OPENAI_TRANSCRIBE_MODEL']?.trim() || 'gpt-4o-mini-transcribe'
    const defaultVoice = process.env['OPENAI_REALTIME_VOICE']?.trim() || 'marin'
    const temperature = readNumber('OPENAI_REALTIME_TEMPERATURE', 0.8, missing)
    const speed = readNumber('OPENAI_REALTIME_SPEED', 1.0, missing)
    const vadSilenceMs = readNumber('OPENAI_VAD_SILENCE_MS', 500, missing)
    const vadPrefixPaddingMs = readNumber('OPENAI_VAD_PREFIX_PADDING_MS', 300, missing)
    const geminiStartSensitivity = readSensitivity('AGENT_GEMINI_START_SENSITIVITY', 'high')
    const geminiEndSensitivity = readSensitivity('AGENT_GEMINI_END_SENSITIVITY', 'high')
    const geminiMinSilenceMs = readNumber('AGENT_GEMINI_MIN_SILENCE_MS', 600, missing)
    const geminiContextTriggerTokens = readNumber(
        'AGENT_GEMINI_CONTEXT_TRIGGER_TOKENS',
        16_000,
        missing,
    )
    const httpPort = readNumber('AGENT_WORKER_HTTP_PORT', 6026, missing)
    const idleProcesses = readNumber('AGENT_WORKER_IDLE_PROCESSES', 1, missing)
    const loadThreshold = readNumber('AGENT_WORKER_LOAD_THRESHOLD', 0.75, missing)
    const maxConcurrentJobs = readMaxConcurrentJobs('AGENT_MAX_CONCURRENT_JOBS', missing)
    const requestTimeoutMs = readNumber('AGENT_WORKER_REQUEST_TIMEOUT_MS', 10_000, missing)
    const kbLookupTimeoutMs = readNumber('AGENT_WORKER_KB_LOOKUP_TIMEOUT_MS', 1200, missing)
    const userSilenceMs = readNumber('AGENT_WORKER_USER_SILENCE_MS', 7000, missing)
    const userSilenceMaxPrompts = readNumber('AGENT_WORKER_USER_SILENCE_MAX_PROMPTS', 2, missing)

    if (coreUrl !== '') {
        try {
            new URL(coreUrl)
        } catch {
            missing.push('VOICE_CORE_URL (invalid URL)')
        }
    }

    if (internalToken !== '' && internalToken.length < 32) {
        missing.push('VOICE_CORE_INTERNAL_TOKEN (length < 32)')
    }

    if (temperature < 0 || temperature > 2) {
        missing.push('OPENAI_REALTIME_TEMPERATURE (must be in [0, 2])')
    }

    if (vadSilenceMs < 100 || vadSilenceMs > 2000) {
        missing.push('OPENAI_VAD_SILENCE_MS (must be in [100, 2000])')
    }

    if (geminiMinSilenceMs < 500 || geminiMinSilenceMs > 5000) {
        missing.push('AGENT_GEMINI_MIN_SILENCE_MS (must be in [500, 5000])')
    }

    if (geminiContextTriggerTokens < 4000 || geminiContextTriggerTokens > 100000) {
        missing.push('AGENT_GEMINI_CONTEXT_TRIGGER_TOKENS (must be in [4000, 100000])')
    }

    if (httpPort < 1024 || httpPort > 65535) {
        missing.push('AGENT_WORKER_HTTP_PORT (must be in [1024, 65535])')
    }

    if (kbLookupTimeoutMs < 400 || kbLookupTimeoutMs > 3000) {
        missing.push('AGENT_WORKER_KB_LOOKUP_TIMEOUT_MS (must be in [400, 3000])')
    }

    if (userSilenceMs < 3000 || userSilenceMs > 30000) {
        missing.push('AGENT_WORKER_USER_SILENCE_MS (must be in [3000, 30000])')
    }

    if (
        !Number.isInteger(userSilenceMaxPrompts) ||
        userSilenceMaxPrompts < 0 ||
        userSilenceMaxPrompts > 5
    ) {
        missing.push('AGENT_WORKER_USER_SILENCE_MAX_PROMPTS (must be an integer in [0, 5])')
    }

    if (missing.length > 0) {
        throw new Error(`voice agent config invalid: missing or invalid ${missing.join(', ')}`)
    }

    return {
        ...(options.backend === undefined ? {} : { backend: options.backend }),
        coreUrl,
        internalToken,
        realtimeModelFallback,
        transcribeModelFallback,
        defaultVoice,
        temperature,
        speed,
        vadSilenceMs,
        vadPrefixPaddingMs,
        geminiStartSensitivity,
        geminiEndSensitivity,
        geminiMinSilenceMs,
        geminiContextTriggerTokens,
        httpPort,
        idleProcesses,
        loadThreshold,
        maxConcurrentJobs,
        requestTimeoutMs,
        kbLookupTimeoutMs,
        userSilenceMs,
        userSilenceMaxPrompts,
    }
}
