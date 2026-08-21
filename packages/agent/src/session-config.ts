import type { WorkerConfig } from './config.js'
import type { VoiceEndReason, VoiceSessionOutcome, VoiceTurnSpeaker } from './contracts.js'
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
    kbLookupEnabled: boolean
    kbLookupMaxCalls: number
    softMinSeconds: number
    softMaxSeconds: number
    /** When the client must start closing a course call; 0 for free training. */
    wrapUpAfterSeconds: number
    /** Absolute ceiling for the call. */
    hardStopSeconds: number
}

export interface KbLookupResult {
    fragments: readonly string[]
    status: 'ok' | 'empty' | 'unavailable'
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
    | {
          event: 'ended'
          occurred_at: string
          end_reason: VoiceEndReason
          outcome?: VoiceSessionOutcome
      }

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
    kb_lookup_enabled: boolean
    kb_lookup_max_calls: number
    soft_min_seconds: number
    soft_max_seconds: number
    wrap_up_after_seconds: number
    hard_stop_seconds: number
}

// The learner is already staring at a connecting call by the time we get here, so it is worth
// waiting out a voice-orchestrator restart or a brief network hiccup: giving up drops the call
// with end_reason=error, which reads as "the conversation ended the moment it started". The
// total stays under the greeting wait window, so a doomed job still fails fast enough.
const FETCH_BACKOFF_MS = [200, 600, 1800, 3000, 4000] as const

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms)
    })
}

/** Host only - enough to spot a wrong orch without logging tokens or full paths. */
export function voiceOrchHost(voiceOrchUrl: string): string {
    try {
        return new URL(voiceOrchUrl).host
    } catch {
        return 'invalid-url'
    }
}

function isGreetingMode(value: unknown): value is GreetingMode {
    return value === 'agent_first' || value === 'user_first'
}

function readBoolean(value: unknown, fallback: boolean): boolean {
    return typeof value === 'boolean' ? value : fallback
}

function readNumberField(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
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
        kb_lookup_enabled: readBoolean(record['kb_lookup_enabled'], false),
        kb_lookup_max_calls: readNumberField(record['kb_lookup_max_calls'], 4),
        soft_min_seconds: readNumberField(record['soft_min_seconds'], 240),
        soft_max_seconds: readNumberField(record['soft_max_seconds'], 480),
        // An orchestrator that does not know these yet leaves the old behaviour in place: no
        // forced closing, and the call cut at its duration limit.
        wrap_up_after_seconds: readNumberField(record['wrap_up_after_seconds'], 0),
        hard_stop_seconds: readNumberField(
            record['hard_stop_seconds'],
            durationLimitSeconds ?? 0,
        ),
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
        kbLookupEnabled: parsed.kb_lookup_enabled,
        kbLookupMaxCalls: parsed.kb_lookup_max_calls,
        softMinSeconds: parsed.soft_min_seconds,
        softMaxSeconds: parsed.soft_max_seconds,
        wrapUpAfterSeconds: parsed.wrap_up_after_seconds,
        hardStopSeconds: parsed.hard_stop_seconds,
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
                kb_lookup_enabled: config.kbLookupEnabled,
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
                voice_orch: voiceOrchHost(cfg.voiceOrchUrl),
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

interface KbLookupResponseBody {
    fragments?: unknown
    status?: unknown
}

export async function lookupKnowledgeBase(
    cfg: WorkerConfig,
    sessionId: string,
    query: string,
    topK: number,
): Promise<KbLookupResult> {
    const url = `${cfg.voiceOrchUrl}/internal/v1/sessions/${encodeURIComponent(sessionId)}/kb-lookup`
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'X-Internal-Token': cfg.internalToken,
            },
            body: JSON.stringify({ query, top_k: topK }),
            signal: AbortSignal.timeout(cfg.kbLookupTimeoutMs),
        })

        if (!response.ok) {
            return { fragments: [], status: 'unavailable' }
        }

        const body = (await response.json()) as KbLookupResponseBody
        const status = body.status
        if (status !== 'ok' && status !== 'empty' && status !== 'unavailable') {
            return { fragments: [], status: 'unavailable' }
        }

        const fragmentsRaw = body.fragments
        const fragments = Array.isArray(fragmentsRaw)
            ? fragmentsRaw.filter((item): item is string => typeof item === 'string')
            : []

        return { fragments, status }
    } catch {
        return { fragments: [], status: 'unavailable' }
    }
}
