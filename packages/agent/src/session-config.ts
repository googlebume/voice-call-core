import type { WorkerConfig } from './config.js'
import type { VoiceEndReason, VoiceSessionOutcome, VoiceTurnSpeaker } from './contracts.js'
import { AGENT_LOCALE_DEFAULT, type AgentLocale, toAgentLocale } from './locale.js'
import { log } from './logger.js'
import type { RealtimeProvider } from './realtime-model.js'

export type GreetingMode = 'agent_first' | 'user_first'

export type SessionChannel = 'browser' | 'phone' | 'line_check'

/** authoring is the admin's course interview: its own end_call outcomes and no document lookup. */
export type SessionMode = 'free' | 'training' | 'exam' | 'authoring'

export interface AgentSessionConfig {
    sessionId: string
    mode: SessionMode
    channel: SessionChannel
    locale: AgentLocale
    followSpokenLanguage: boolean
    systemPrompt: string
    realtimeModel: string
    provider: RealtimeProvider
    transcribeModel: string
    realtimeVoice: string
    /** Backend Responses model of a GPT-Live voice session; empty for every other model. */
    liveBackendModel: string
    /** Reasoning effort of that backend model; empty means the provider default. */
    liveBackendReasoningEffort: string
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
    overtimeAfterSeconds: number
    endBySeconds: number
    /**
     * Контекст повернення. Джоб після повернення менеджера - новий процес, який нічого не
     * пам'ятає: ані розмови, ані нумерації реплік, ані того, скільки часу вже минуло.
     */
    isResume: boolean
    resumeCount: number
    awaySeconds: number
    turnIndexBase: number
    transcriptOffsetBaseMs: number
    remainingSeconds: number
    absenceGraceSeconds: number
    history: readonly AgentHistoryTurn[]
    previousResumeLines: readonly string[]
}

export interface AgentHistoryTurn {
    speaker: VoiceTurnSpeaker
    text: string
}

export interface KbLookupResult {
    fragments: readonly string[]
    status: 'ok' | 'empty' | 'unavailable'
}

export type AgentEvent =
    | { event: 'agent_ready'; occurred_at: string }
    | { event: 'started'; occurred_at: string }
    | {
          event: 'turn'
          occurred_at: string
          turn: {
              turn_index: number
              speaker: VoiceTurnSpeaker
              text: string
              offset_ms: number
              is_resume_reaction?: boolean
          }
      }
    | { event: 'manager_left'; occurred_at: string }
    | { event: 'manager_returned'; occurred_at: string }
    | {
          event: 'usage'
          occurred_at: string
          usage: {
              role: 'voice' | 'voice_backend'
              provider: 'openai' | 'gemini'
              model: string
              /** Session seconds of a voice model priced per second (GPT-Live). */
              billed_seconds?: number
              input_text_tokens: number
              input_audio_tokens: number
              cached_input_text_tokens: number
              cached_input_audio_tokens: number
              output_text_tokens: number
              output_audio_tokens: number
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
    locale: string
    system_prompt: string
    realtime_model: string
    voice_provider: string
    transcribe_model: string
    realtime_voice: string
    live_backend_model: string
    live_backend_reasoning_effort: string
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
    overtime_after_seconds: number
    end_by_seconds: number
    is_resume: boolean
    resume_count: number
    away_seconds: number
    turn_index_base: number
    transcript_offset_base_ms: number
    remaining_seconds: number
    absence_grace_seconds: number
    history: readonly AgentHistoryTurn[]
    previous_resume_lines: readonly string[]
}

function readHistory(value: unknown): readonly AgentHistoryTurn[] {
    if (!Array.isArray(value)) {
        return []
    }
    const turns: AgentHistoryTurn[] = []
    for (const item of value) {
        if (typeof item !== 'object' || item === null) {
            continue
        }
        const record = item as Record<string, unknown>
        const speaker = record['speaker']
        const text = record['text']
        if ((speaker !== 'manager' && speaker !== 'client') || typeof text !== 'string') {
            continue
        }
        turns.push({ speaker, text })
    }
    return turns
}

function readStringList(value: unknown): readonly string[] {
    if (!Array.isArray(value)) {
        return []
    }
    return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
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

export function readSessionChannel(value: unknown): SessionChannel {
    return value === 'phone' || value === 'line_check' ? value : 'browser'
}

export function readSessionMode(value: unknown): SessionMode {
    return value === 'training' || value === 'exam' || value === 'authoring' ? value : 'free'
}

function readBoolean(value: unknown, fallback: boolean): boolean {
    return typeof value === 'boolean' ? value : fallback
}

function readNumberField(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function parseAgentConfig(body: unknown, sessionId: string): AgentSessionConfig {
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

    const rawLocale = record['locale']
    let locale: AgentLocale = AGENT_LOCALE_DEFAULT
    if (typeof rawLocale === 'string' && rawLocale !== '') {
        const parsedLocale = toAgentLocale(rawLocale)
        if (parsedLocale !== rawLocale) {
            log.warn('unknown agent locale in config, falling back to default', {
                session_id: sessionId,
                raw_locale: rawLocale,
                fallback: AGENT_LOCALE_DEFAULT,
            })
        }
        locale = parsedLocale
    }

    const parsed: AgentConfigResponseBody = {
        session_id: typeof record['session_id'] === 'string' ? record['session_id'] : sessionId,
        locale: typeof record['locale'] === 'string' ? record['locale'] : AGENT_LOCALE_DEFAULT,
        system_prompt: systemPrompt,
        realtime_model:
            typeof record['realtime_model'] === 'string' && record['realtime_model'] !== ''
                ? record['realtime_model']
                : '',
        voice_provider: typeof record['voice_provider'] === 'string' ? record['voice_provider'] : 'openai',
        transcribe_model: typeof record['transcribe_model'] === 'string' ? record['transcribe_model'] : '',
        realtime_voice:
            typeof record['realtime_voice'] === 'string' && record['realtime_voice'] !== ''
                ? record['realtime_voice']
                : 'marin',
        live_backend_model:
            typeof record['live_backend_model'] === 'string' ? record['live_backend_model'].trim() : '',
        live_backend_reasoning_effort:
            typeof record['live_backend_reasoning_effort'] === 'string'
                ? record['live_backend_reasoning_effort'].trim()
                : '',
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
        overtime_after_seconds: readNumberField(
            record['overtime_after_seconds'],
            readNumberField(record['wrap_up_after_seconds'], 0),
        ),
        end_by_seconds: readNumberField(record['end_by_seconds'], 0),
        // Старший оркестратор цих полів не знає - тоді джоб поводиться як раніше: перше
        // під'єднання, нумерація з нуля, порожній контекст.
        is_resume: readBoolean(record['is_resume'], false),
        resume_count: readNumberField(record['resume_count'], 0),
        away_seconds: readNumberField(record['away_seconds'], 0),
        turn_index_base: readNumberField(record['turn_index_base'], 0),
        transcript_offset_base_ms: readNumberField(record['transcript_offset_base_ms'], 0),
        remaining_seconds: readNumberField(record['remaining_seconds'], 0),
        absence_grace_seconds: readNumberField(record['absence_grace_seconds'], 0),
        history: readHistory(record['history']),
        previous_resume_lines: readStringList(record['previous_resume_lines']),
    }

    const rawProvider = parsed.voice_provider ?? 'openai'
    const provider: RealtimeProvider = rawProvider === 'gemini' ? 'gemini' : 'openai'
    if (provider === 'openai' && rawProvider !== 'openai') {
        log.warn('unknown voice provider in config, falling back to openai', {
            session_id: sessionId,
            raw_provider: rawProvider,
            fallback: 'openai',
        })
    }

    const mode = readSessionMode(record['mode'])

    return {
        sessionId: parsed.session_id,
        mode,
        channel: readSessionChannel(record['channel']),
        locale,
        followSpokenLanguage: mode === 'authoring' && record['follow_spoken_language'] === true,
        systemPrompt: parsed.system_prompt,
        realtimeModel: parsed.realtime_model,
        provider,
        transcribeModel: parsed.transcribe_model,
        realtimeVoice: parsed.realtime_voice,
        liveBackendModel: parsed.live_backend_model,
        liveBackendReasoningEffort: parsed.live_backend_reasoning_effort,
        temperature: parsed.temperature,
        speed: parsed.speed,
        vadSilenceMs: parsed.vad_silence_ms,
        vadPrefixPaddingMs: parsed.vad_prefix_padding_ms,
        durationLimitSeconds: parsed.duration_limit_seconds,
        greetingMode: parsed.greeting_mode,
        // The interview never looks into documents, whatever the orchestrator says.
        kbLookupEnabled: mode !== 'authoring' && parsed.kb_lookup_enabled,
        kbLookupMaxCalls: parsed.kb_lookup_max_calls,
        softMinSeconds: parsed.soft_min_seconds,
        softMaxSeconds: parsed.soft_max_seconds,
        wrapUpAfterSeconds: parsed.wrap_up_after_seconds,
        overtimeAfterSeconds: parsed.overtime_after_seconds,
        endBySeconds: parsed.end_by_seconds,
        isResume: parsed.is_resume,
        resumeCount: parsed.resume_count,
        awaySeconds: parsed.away_seconds,
        turnIndexBase: parsed.turn_index_base,
        transcriptOffsetBaseMs: parsed.transcript_offset_base_ms,
        remainingSeconds: parsed.remaining_seconds,
        absenceGraceSeconds: parsed.absence_grace_seconds,
        history: parsed.history,
        previousResumeLines: parsed.previous_resume_lines,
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
            const realtimeModel =
                config.realtimeModel.trim() === '' ? cfg.realtimeModelFallback : config.realtimeModel
            const transcribeModel =
                config.provider === 'openai' && config.transcribeModel.trim() === ''
                    ? cfg.transcribeModelFallback
                    : config.transcribeModel
            log.info('agent-config fetched', {
                session_id: sessionId,
                locale: config.locale,
                prompt_length: config.systemPrompt.length,
                realtime_model: realtimeModel,
                greeting_mode: config.greetingMode,
                mode: config.mode,
                channel: config.channel,
                kb_lookup_enabled: config.kbLookupEnabled,
            })
            return {
                ...config,
                realtimeModel,
                transcribeModel,
            }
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

export type SessionOpenProbe = 'open' | 'closed' | 'unknown'

export async function probeSessionOpen(cfg: WorkerConfig, sessionId: string): Promise<SessionOpenProbe> {
    const url = `${cfg.voiceOrchUrl}/internal/v1/sessions/${encodeURIComponent(sessionId)}/agent-config`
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
            return 'closed'
        }
        return response.ok ? 'open' : 'unknown'
    } catch {
        return 'unknown'
    }
}

// 'timed_out': the request was aborted after the timeout, so the orchestrator may still have
// applied it. Only idempotent events (turns) retry it; `started` and `manager_left` do not,
// because a late first attempt plus a retry would start a second egress or re-mark away.
export type EventDelivery = 'delivered' | 'retryable' | 'timed_out' | 'rejected'

export interface EventRetryOptions {
    backoffMs: readonly number[]
    retryOnTimeout?: boolean
    shouldContinue?: () => boolean
    sleep?: (ms: number) => Promise<void>
}

function isRetryableStatus(status: number): boolean {
    return status === 429 || status >= 500
}

export async function sendEvent(
    cfg: WorkerConfig,
    sessionId: string,
    event: AgentEvent,
): Promise<EventDelivery> {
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
            return isRetryableStatus(response.status) ? 'retryable' : 'rejected'
        }
        return 'delivered'
    } catch (err) {
        log.warn('reportEvent error', {
            session_id: sessionId,
            event: event.event,
            error: err instanceof Error ? err.message : String(err),
        })
        return isTimeout(err) ? 'timed_out' : 'retryable'
    }
}

function isTimeout(err: unknown): boolean {
    return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
}

function shouldRetry(delivery: EventDelivery, options: EventRetryOptions): boolean {
    return delivery === 'retryable' || (delivery === 'timed_out' && options.retryOnTimeout === true)
}

export async function reportEvent(
    cfg: WorkerConfig,
    sessionId: string,
    event: AgentEvent,
): Promise<void> {
    await sendEvent(cfg, sessionId, event)
}

export async function retryEvent(
    cfg: WorkerConfig,
    sessionId: string,
    event: AgentEvent,
    options: EventRetryOptions,
): Promise<EventDelivery> {
    const wait = options.sleep ?? sleep
    const keepGoing = options.shouldContinue ?? (() => true)
    let delivery: EventDelivery = 'retryable'
    for (const [attempt, delay] of options.backoffMs.entries()) {
        if (!keepGoing()) {
            return delivery
        }
        log.warn('agent event not delivered, retrying', {
            session_id: sessionId,
            event: event.event,
            attempt: attempt + 1,
            backoff_ms: delay,
        })
        await wait(delay)
        if (!keepGoing()) {
            return delivery
        }
        delivery = await sendEvent(cfg, sessionId, event)
        if (!shouldRetry(delivery, options)) {
            return delivery
        }
    }
    return delivery
}

export async function reportEventWithRetry(
    cfg: WorkerConfig,
    sessionId: string,
    event: AgentEvent,
    options: EventRetryOptions,
): Promise<EventDelivery> {
    const delivery = await sendEvent(cfg, sessionId, event)
    if (!shouldRetry(delivery, options)) {
        return delivery
    }
    return retryEvent(cfg, sessionId, event, options)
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
