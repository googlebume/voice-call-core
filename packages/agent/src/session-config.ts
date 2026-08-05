import type { WorkerConfig } from './config.js'
import type { VoiceEndReason, VoiceTurnSpeaker } from './contracts.js'
import { log } from './logger.js'

export type GreetingMode = 'agent_first' | 'user_first'

export interface AgentSessionConfig {
    sessionId: string
    systemPrompt: string
    realtimeModel: string
    realtimeVoice: string
    temperature: number
    speed: number
    vadSilenceMs: number
    vadPrefixPaddingMs: number
    durationLimitSeconds: number | null
    greetingMode: GreetingMode
}

export type AgentEvent =
    | { event: 'started'; occurred_at: string }
    | {
          event: 'turn'
          occurred_at: string
          turn: {
              turn_index: number
              speaker: VoiceTurnSpeaker
              text: string
              offset_ms: number
          }
      }
    | { event: 'ended'; occurred_at: string; end_reason: VoiceEndReason }

interface AgentConfigResponseBody {
    session_id: string
    system_prompt: string
    realtime_model: string
    realtime_voice: string
    temperature: number
    speed: number
    vad_silence_ms: number
    vad_prefix_padding_ms: number
    duration_limit_seconds: number | null
    greeting_mode: GreetingMode
}

const FETCH_BACKOFF_MS = [200, 600, 1800] as const

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms)
    })
}

function isGreetingMode(value: unknown): value is GreetingMode {
    return value === 'agent_first' || value === 'user_first'
}

function parseAgentConfig(body: unknown, sessionId: string): AgentSessionConfig {
    if (typeof body !== 'object' || body === null) {
        throw new Error(`agent-config response is not an object for session ${sessionId}`)
    }
    const record = body as Record<string, unknown>
    const systemPrompt = record['system_prompt']
    if (typeof systemPrompt !== 'string' || systemPrompt.trim() === '') {
        throw new Error(`agent-config missing system_prompt for session ${sessionId}`)
    }
    const greetingMode = record['greeting_mode']
    if (!isGreetingMode(greetingMode)) {
        throw new Error(`agent-config invalid greeting_mode for session ${sessionId}`)
    }
    const durationRaw = record['duration_limit_seconds']
    const durationLimitSeconds =
        durationRaw === null || durationRaw === undefined
            ? null
            : typeof durationRaw === 'number'
              ? durationRaw
              : null

    const parsed: AgentConfigResponseBody = {
        session_id: typeof record['session_id'] === 'string' ? record['session_id'] : sessionId,
        system_prompt: systemPrompt,
        realtime_model:
            typeof record['realtime_model'] === 'string' && record['realtime_model'] !== ''
                ? record['realtime_model']
                : 'gpt-realtime-2',
        realtime_voice:
            typeof record['realtime_voice'] === 'string' && record['realtime_voice'] !== ''
                ? record['realtime_voice']
                : 'marin',
        temperature: typeof record['temperature'] === 'number' ? record['temperature'] : 0.8,
        speed: typeof record['speed'] === 'number' ? record['speed'] : 1.0,
        vad_silence_ms: typeof record['vad_silence_ms'] === 'number' ? record['vad_silence_ms'] : 500,
        vad_prefix_padding_ms:
            typeof record['vad_prefix_padding_ms'] === 'number' ? record['vad_prefix_padding_ms'] : 300,
        duration_limit_seconds: durationLimitSeconds,
        greeting_mode: greetingMode,
    }

    return {
        sessionId: parsed.session_id,
        systemPrompt: parsed.system_prompt,
        realtimeModel: parsed.realtime_model,
        realtimeVoice: parsed.realtime_voice,
        temperature: parsed.temperature,
        speed: parsed.speed,
        vadSilenceMs: parsed.vad_silence_ms,
        vadPrefixPaddingMs: parsed.vad_prefix_padding_ms,
        durationLimitSeconds: parsed.duration_limit_seconds,
        greetingMode: parsed.greeting_mode,
    }
}

export async function fetchSessionConfig(
    cfg: WorkerConfig,
    sessionId: string,
): Promise<AgentSessionConfig> {
    const url = `${cfg.voiceOrchUrl}/internal/v1/sessions/${encodeURIComponent(sessionId)}/agent-config`
    let lastError: Error = new Error('fetchSessionConfig failed')

    for (let attempt = 0; attempt < FETCH_BACKOFF_MS.length; attempt += 1) {
        try {
            const response = await fetch(url, {
                method: 'GET',
                headers: {
                    Accept: 'application/json',
                    'X-Internal-Token': cfg.internalToken,
                },
                signal: AbortSignal.timeout(cfg.requestTimeoutMs),
            })

            if (response.status === 404) {
                throw new Error(`agent-config not found for session ${sessionId}`)
            }

            if (!response.ok) {
                throw new Error(`agent-config HTTP ${response.status} for session ${sessionId}`)
            }

            const body: unknown = await response.json()
            const config = parseAgentConfig(body, sessionId)
            log.info('agent-config fetched', {
                session_id: sessionId,
                prompt_length: config.systemPrompt.length,
                realtime_model: config.realtimeModel,
                greeting_mode: config.greetingMode,
            })
            return config
        } catch (err) {
            lastError = err instanceof Error ? err : new Error(String(err))
            if (lastError.message.includes('not found')) {
                throw lastError
            }
            const delay = FETCH_BACKOFF_MS[attempt]
            if (delay === undefined) {
                break
            }
            log.warn('agent-config fetch failed, retrying', {
                session_id: sessionId,
                attempt: attempt + 1,
                error: lastError.message,
                backoff_ms: delay,
            })
            await sleep(delay)
        }
    }

    throw lastError
}

export async function reportEvent(
    cfg: WorkerConfig,
    sessionId: string,
    event: AgentEvent,
): Promise<void> {
    const url = `${cfg.voiceOrchUrl}/internal/v1/sessions/${encodeURIComponent(sessionId)}/events`
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'X-Internal-Token': cfg.internalToken,
            },
            body: JSON.stringify(event),
            signal: AbortSignal.timeout(5_000),
        })
        if (!response.ok) {
            log.warn('reportEvent failed', {
                session_id: sessionId,
                event: event.event,
                status: response.status,
            })
        }
    } catch (err) {
        log.warn('reportEvent error', {
            session_id: sessionId,
            event: event.event,
            error: err instanceof Error ? err.message : String(err),
        })
    }
}
