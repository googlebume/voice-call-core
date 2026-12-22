import { EndSensitivity, StartSensitivity } from '@google/genai'
import * as openai from '@livekit/agents-plugin-openai'
import * as google from '#google-plugin'
import { voice } from '@livekit/agents'
import { buildAgentInstructions, buildTimingGuidance } from './agent-instructions.js'
import { endCallOutcomesFor } from './end-marker.js'
import type { DuplexDelta } from './duplex-transcript.js'
import type { VoiceTurnSpeaker } from './contracts.js'
import type { AgentSessionConfig } from './session-config.js'
import type { WorkerConfig } from './config.js'
import { GEMINI_AUDIO_FORWARD_IDLE_TIMEOUT_MS } from './runtime-constants.js'
import { buildInputAudioTranscription } from './transcription.js'
import {
    geminiLiveCapabilities,
    isGptLiveModel,
    openAIRealtimeCapabilities,
} from './realtime-capabilities.js'
import { log } from './logger.js'
import { resolvePrompt } from './prompts.js'
import { realtimeProviderFactory, type RealtimeProvider } from './providers.js'


export function supportsContextOnlyInstructions(provider: RealtimeProvider): boolean {
    return provider !== 'gemini'
}

export interface RealtimeModelHandle {
    llm: NonNullable<voice.AgentSessionOptions['llm']>
    provider: RealtimeProvider
    model: string
    canGenerateReply: boolean
    /** Whether the input transcription is held to the session language. */
    pinsInputLanguage: boolean
    sendRealtimeText: (text: string) => boolean
    /** Stops the model from hearing the user while the call is paused. Only a full-duplex
     * model needs it: it keeps listening and decides on its own when to speak. */
    setInputMuted: (muted: boolean) => void
    /** Timed transcript of a full-duplex model; `null` for every other model. */
    duplexTimeline: DuplexTimeline | null
    /** Hands a full-duplex model a stage direction to act on in its own time; `null` elsewhere.
     * Returns false when there is no live session to take it yet. */
    sendCommentary: ((text: string) => boolean) | null
    /** Extra session options of a custom provider: STT, TTS and VAD of a cascaded pipeline. */
    sessionOptions?: Partial<voice.AgentSessionOptions>
}

export interface TranscriptTimingListener {
    onSessionStarted: () => void
    onDelta: (speaker: VoiceTurnSpeaker, delta: DuplexDelta) => void
}

export interface DuplexTimeline {
    subscribe: (listener: TranscriptTimingListener) => void
}

/** GPT-Live keeps a single live session per call; the worker needs it to mute input on pause. */
export class TrackedGPTLiveModel extends openai.realtime.GPTLiveModel {
    activeSession: openai.realtime.GPTLiveSession | undefined
    private readonly timingListeners = new Set<TranscriptTimingListener>()

    override session(): openai.realtime.GPTLiveSession {
        const session = super.session()
        this.activeSession = session
        session.on('openai_server_event_received', (event) => {
            if (event.type === 'session.started') {
                for (const listener of this.timingListeners) listener.onSessionStarted()
                return
            }
            if (event.type !== 'session.input_transcript.delta' && event.type !== 'session.output_transcript.delta') {
                return
            }
            const speaker: VoiceTurnSpeaker = event.type === 'session.input_transcript.delta' ? 'user' : 'agent'
            const delta = { text: event.delta ?? '', startMs: event.start_ms ?? null, endMs: event.end_ms ?? null }
            log.debug('gpt-live transcript timing', {
                speaker,
                start_ms: delta.startMs,
                end_ms: delta.endMs,
                chars: delta.text.length,
            })
            for (const listener of this.timingListeners) listener.onDelta(speaker, delta)
        })
        return session
    }

    subscribeTranscriptTiming(listener: TranscriptTimingListener): void {
        this.timingListeners.add(listener)
    }
}

type GptLiveReasoningEffort = NonNullable<
    NonNullable<openai.realtime.ResponsesDelegationOptions['reasoning']>['effort']
>

const GPT_LIVE_REASONING_EFFORTS: readonly GptLiveReasoningEffort[] = [
    'none',
    'minimal',
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
]

function gptLiveReasoningEffort(value: string): GptLiveReasoningEffort | undefined {
    return GPT_LIVE_REASONING_EFFORTS.find((effort) => effort === value)
}

// The voice persona never reaches GPT-Live's backend model, yet that model is the one that calls the
// tools. It decides from the conversation, so it needs the call's ground rules.
function liveBackendInstructions(cfg: AgentSessionConfig): string {
    const outcomes = endCallOutcomesFor(cfg.profile, cfg.outcomes)
        .map((outcome) => (outcome.description === '' ? outcome.id : `${outcome.id} (${outcome.description})`))
        .join('; ')
    const rules =
        cfg.profile === 'interview'
            ? 'You are the silent backend of an interview call. Follow the conversation in any language. ' +
              'Call end_call once the interviewer has thanked the person and said goodbye.'
            : 'You are the backend of a voice call and never speak to the person on the line. Call end_call ' +
              'when one of these has happened: the person has been seriously rude or insulting; the person has ' +
              'stayed silent or unresponsive for a long time; both sides have agreed to end the conversation; or ' +
              'the voice has said a complete goodbye. Otherwise the call goes on: an objection, a weak argument or ' +
              'a mildly sharp remark are not reasons to end it.'
    const lookup = cfg.kbLookupEnabled
        ? ' Call lookup_docs only when the person mentions a document, number or condition the voice lacks, ' +
          'with one short query about a single fact.'
        : ''
    return resolvePrompt(
        'liveBackend',
        `${rules} Outcomes: ${outcomes}.${lookup} When no tool is needed, do nothing.`,
        { profile: cfg.profile, locale: cfg.locale },
    )
}

// GPT-Live accepts at most 8192 rendered tokens of instructions and history at startup.
// Cyrillic prompts run at roughly three characters per token, so the estimate warns early.
const GPT_LIVE_STARTUP_TOKEN_LIMIT = 8192
const CHARS_PER_TOKEN_ESTIMATE = 3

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
            ? buildTimingGuidance(
                  sessionConfig.durationLimitSeconds ?? 0,
                  sessionConfig.profile,
                  sessionConfig.locale,
              )
            : ''
    const baseInstructions = buildAgentInstructions(sessionConfig.systemPrompt, {
        documentLookup: sessionConfig.kbLookupEnabled,
        profile: sessionConfig.profile,
        locale: sessionConfig.locale,
    })
    const instructions =
        timingGuidance === '' ? baseInstructions : `${baseInstructions}\n\n${timingGuidance}`
    const realtime = createRealtimeModel(
        { ...sessionConfig, systemPrompt: instructions },
        workerConfig,
    )
    const session = new voice.AgentSession({
        llm: realtime.llm,
        // The provider detects turns itself; the SDK's default local VAD and end-of-turn model
        // would only be ignored (see skipLocalInferencePreload).
        vad: null,
        turnHandling: { turnDetection: null },
        ...(realtime.provider === 'gemini'
            ? { forwardAudioIdleTimeout: GEMINI_AUDIO_FORWARD_IDLE_TIMEOUT_MS }
            : {}),
        ...realtime.sessionOptions,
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
    const custom = realtimeProviderFactory(cfg.provider)
    if (custom !== undefined) {
        const { llm, sessionOptions, handle } = custom(cfg, worker)
        return {
            canGenerateReply: true,
            pinsInputLanguage: false,
            sendRealtimeText: (): boolean => false,
            setInputMuted: (): void => undefined,
            duplexTimeline: null,
            sendCommentary: null,
            ...(sessionOptions === undefined ? {} : { sessionOptions }),
            ...handle,
            llm,
            provider: cfg.provider,
            model: cfg.realtimeModel,
        }
    }
    if (cfg.provider === 'openai' && isGptLiveModel(cfg.realtimeModel)) {
        return createGptLiveModel(cfg)
    }
    if (cfg.provider === 'gemini') {
        const apiKey = geminiApiKey()
        if (apiKey === undefined) {
            throw new Error(
                'one of GEMINI_API_KEY, AI_GEMINI_API_KEY, or GOOGLE_GENAI_API_KEY is required to create Gemini RealtimeModel',
            )
        }
        const capabilities = geminiLiveCapabilities(cfg.realtimeModel)
        const pinsInputLanguage = capabilities.acceptsLanguageCode && !cfg.followSpokenLanguage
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
            ...(pinsInputLanguage ? { language: geminiLanguage(cfg.locale) } : {}),
            // gemini-3.8-live takes no language code for the session, but its recognizer takes
            // a hint of its own; without it short replies are transcribed in a guessed language.
            // A session that follows the spoken language leaves the recognizer free.
            inputAudioTranscription:
                capabilities.acceptsTranscriptionLanguage && !cfg.followSpokenLanguage
                    ? { languageCodes: [geminiLanguage(cfg.locale)] }
                    : {},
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
            // and the user keeps talking, Gemini has to cancel that reply and accept the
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
            pinsInputLanguage,
            sendRealtimeText: (text: string): boolean => llm.sendRealtimeText(text),
            setInputMuted: (): void => undefined,
            duplexTimeline: null,
            sendCommentary: null,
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
        inputAudioTranscription: cfg.followSpokenLanguage
            ? { model: cfg.transcribeModel }
            : buildInputAudioTranscription(cfg.locale, cfg.transcribeModel, cfg.profile),
        // Headset or laptop microphone: with background noise suppressed the recognizer has
        // less to hallucinate from in the pauses.
        inputAudioNoiseReduction: { type: 'near_field' },
        turnDetection: {
            type: 'server_vad',
            prefix_padding_ms: cfg.vadPrefixPaddingMs,
            silence_duration_ms: cfg.vadSilenceMs,
        },
    }), provider: 'openai', model: cfg.realtimeModel, canGenerateReply: true, pinsInputLanguage: !cfg.followSpokenLanguage, sendRealtimeText: (): boolean => false, setInputMuted: (): void => undefined, duplexTimeline: null, sendCommentary: null }
}

function createGptLiveModel(cfg: AgentSessionConfig): RealtimeModelHandle {
    const apiKey = process.env['OPENAI_API_KEY']
    if (apiKey === undefined || apiKey.trim() === '') {
        throw new Error('OPENAI_API_KEY is required to create GPTLiveModel')
    }
    if (cfg.liveBackendModel === '') {
        log.warn('GPT-Live session has no backend model, the plugin default applies', {
            session_id: cfg.sessionId,
        })
    }
    const estimatedTokens = Math.ceil(cfg.systemPrompt.length / CHARS_PER_TOKEN_ESTIMATE)
    if (estimatedTokens > GPT_LIVE_STARTUP_TOKEN_LIMIT) {
        log.warn('GPT-Live instructions may exceed the startup context limit', {
            session_id: cfg.sessionId,
            prompt_length: cfg.systemPrompt.length,
            estimated_tokens: estimatedTokens,
            limit_tokens: GPT_LIVE_STARTUP_TOKEN_LIMIT,
        })
    }
    const effort = gptLiveReasoningEffort(cfg.liveBackendReasoningEffort)
    // Temperature, speed, VAD, noise reduction and the transcription model do not exist for
    // GPT-Live: the model owns turn-taking and transcribes both sides itself.
    const llm = new TrackedGPTLiveModel({
        apiKey,
        model: cfg.realtimeModel,
        voice: cfg.realtimeVoice,
        responsesOptions: {
            instructions: liveBackendInstructions(cfg),
            ...(cfg.liveBackendModel === '' ? {} : { model: cfg.liveBackendModel }),
            ...(effort === undefined ? {} : { reasoning: { effort } }),
        },
    })
    return {
        llm,
        provider: 'openai',
        model: cfg.realtimeModel,
        canGenerateReply: true,
        pinsInputLanguage: false,
        sendRealtimeText: (): boolean => false,
        duplexTimeline: {
            subscribe: (listener: TranscriptTimingListener): void => {
                llm.subscribeTranscriptTiming(listener)
            },
        },
        sendCommentary: (text: string): boolean => {
            const session = llm.activeSession
            if (session === undefined) {
                return false
            }
            session.appendCommentary(text)
            return true
        },
        setInputMuted: (muted: boolean): void => {
            const session = llm.activeSession
            if (session === undefined) {
                return
            }
            if (muted) {
                session.muteInput()
            } else {
                session.unmuteInput()
            }
        },
    }
}
