export interface WorkerConfig {
    voiceOrchUrl: string
    internalToken: string
    realtimeModelFallback: string
    transcribeModelFallback: string
    defaultVoice: string
    temperature: number
    speed: number
    vadSilenceMs: number
    vadPrefixPaddingMs: number
    httpPort: number
    idleProcesses: number
    loadThreshold: number
    requestTimeoutMs: number
    kbLookupTimeoutMs: number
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

export function loadConfig(): WorkerConfig {
    const missing: string[] = []

    readRequired('LIVEKIT_URL', missing)
    readRequired('LIVEKIT_API_KEY', missing)
    readRequired('LIVEKIT_API_SECRET', missing)
    readRequired('LIVEKIT_AGENT_NAME', missing)
    readRequired('OPENAI_API_KEY', missing)

    const voiceOrchUrl = readRequired('AGENT_WORKER_VOICE_ORCH_URL', missing)
    const internalToken = readRequired('VOICE_AGENT_INTERNAL_TOKEN', missing)
    const realtimeModelFallback = process.env['OPENAI_REALTIME_MODEL']?.trim() || 'gpt-realtime-2'
    const transcribeModelFallback =
        process.env['OPENAI_TRANSCRIBE_MODEL']?.trim() || 'gpt-4o-mini-transcribe'
    const defaultVoice = process.env['OPENAI_REALTIME_VOICE']?.trim() || 'marin'
    const temperature = readNumber('OPENAI_REALTIME_TEMPERATURE', 0.8, missing)
    const speed = readNumber('OPENAI_REALTIME_SPEED', 1.0, missing)
    const vadSilenceMs = readNumber('OPENAI_VAD_SILENCE_MS', 500, missing)
    const vadPrefixPaddingMs = readNumber('OPENAI_VAD_PREFIX_PADDING_MS', 300, missing)
    const httpPort = readNumber('AGENT_WORKER_HTTP_PORT', 6026, missing)
    const idleProcesses = readNumber('AGENT_WORKER_IDLE_PROCESSES', 1, missing)
    const loadThreshold = readNumber('AGENT_WORKER_LOAD_THRESHOLD', 0.75, missing)
    const requestTimeoutMs = readNumber('AGENT_WORKER_REQUEST_TIMEOUT_MS', 10_000, missing)
    const kbLookupTimeoutMs = readNumber('AGENT_WORKER_KB_LOOKUP_TIMEOUT_MS', 1200, missing)

    if (voiceOrchUrl !== '') {
        try {
            new URL(voiceOrchUrl)
        } catch {
            missing.push('AGENT_WORKER_VOICE_ORCH_URL (invalid URL)')
        }
    }

    if (internalToken !== '' && internalToken.length < 32) {
        missing.push('VOICE_AGENT_INTERNAL_TOKEN (length < 32)')
    }

    if (temperature < 0 || temperature > 2) {
        missing.push('OPENAI_REALTIME_TEMPERATURE (must be in [0, 2])')
    }

    if (vadSilenceMs < 100 || vadSilenceMs > 2000) {
        missing.push('OPENAI_VAD_SILENCE_MS (must be in [100, 2000])')
    }

    if (httpPort < 1024 || httpPort > 65535) {
        missing.push('AGENT_WORKER_HTTP_PORT (must be in [1024, 65535])')
    }

    if (kbLookupTimeoutMs < 400 || kbLookupTimeoutMs > 3000) {
        missing.push('AGENT_WORKER_KB_LOOKUP_TIMEOUT_MS (must be in [400, 3000])')
    }

    if (missing.length > 0) {
        throw new Error(`agent-worker config invalid: missing or invalid ${missing.join(', ')}`)
    }

    return {
        voiceOrchUrl,
        internalToken,
        realtimeModelFallback,
        transcribeModelFallback,
        defaultVoice,
        temperature,
        speed,
        vadSilenceMs,
        vadPrefixPaddingMs,
        httpPort,
        idleProcesses,
        loadThreshold,
        requestTimeoutMs,
        kbLookupTimeoutMs,
    }
}
