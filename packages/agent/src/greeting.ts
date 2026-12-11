import { voice, type JobContext } from '@livekit/agents'
import { RoomEvent, TrackKind, type LocalTrack } from '@livekit/rtc-node'
import { VOICE_TOPIC_BROWSER_READY } from './contracts.js'
import { log } from './logger.js'
import { isCalleeParticipant } from './phone.js'
import type { ParticipantLike } from './presence.js'
import type { RealtimeProvider } from './realtime-model.js'
import {
    GEMINI_OPENING_INSTRUCTION,
    GPT_LIVE_OPENING_INSTRUCTION,
    AGENT_AUDIO_SUBSCRIBED_WAIT_MS,
    BROWSER_AUDIO_READY_WAIT_MS,
    GREETING_MAX_ATTEMPTS,
    GREETING_MEDIA_SETTLE_MS,
    GREETING_RETRY_DELAY_MS,
    GREETING_SUBSCRIBED_SETTLE_MS,
    GPT_LIVE_GREETING_RETRY_DELAY_MS,
    GREETING_WAIT_TIMEOUT_MS,
} from './runtime-constants.js'
import type { PromptedSpeech } from './speech-prompt.js'

/**
 * The agent is dispatched by the manager's own join, so it usually finds them already in
 * the room - but not always. A reconnecting browser, a slow subscribe or a re-issued token
 * all leave a window where the greeting would be published into a room nobody is listening
 * to, and the call then looks like a silent client waiting for the manager to speak first.
 */

export type GreetingOutcome = 'greeted' | 'timeout' | 'error'

/** What the listener wait resolves to once the browser is confirmed to receive the agent audio. */
export const AGENT_AUDIO_SUBSCRIBED = 'agent_audio_subscribed'

export interface GreetOnManagerJoinDeps {
    /** Resolves once the manager's participant is in the room. */
    waitForManager: () => Promise<unknown>
    greet: () => void
    timeoutMs: number
    /** Give the browser time to subscribe to the newly published audio track. */
    settleMs?: number
    /**
     * Used instead of settleMs when the wait resolved to AGENT_AUDIO_SUBSCRIBED: the subscription
     * the blind settle stood in for is already confirmed, only attaching the audio is left.
     */
    subscribedSettleMs?: number
    /** Injected so the wait is testable without real timers. */
    sleep?: (ms: number) => Promise<void>
    onOutcome?: (outcome: GreetingOutcome) => void
}

const TIMED_OUT = Symbol('timed-out')

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms)
    })
}

/**
 * Greets as soon as the manager is present. Waiting is best effort only: if the wait fails
 * or runs out, the greeting still goes out, because a late greeting beats a mute client.
 */
export async function greetOnManagerJoin(deps: GreetOnManagerJoinDeps): Promise<GreetingOutcome> {
    const sleep = deps.sleep ?? defaultSleep
    let outcome: GreetingOutcome
    let subscribed = false

    try {
        const arrived = await Promise.race([
            deps.waitForManager(),
            sleep(deps.timeoutMs).then(() => TIMED_OUT),
        ])
        outcome = arrived === TIMED_OUT ? 'timeout' : 'greeted'
        subscribed = arrived === AGENT_AUDIO_SUBSCRIBED
    } catch {
        outcome = 'error'
    }

    deps.onOutcome?.(outcome)
    const settleMs = subscribed ? (deps.subscribedSettleMs ?? deps.settleMs ?? 0) : (deps.settleMs ?? 0)
    if (settleMs > 0) {
        await sleep(settleMs)
    }
    deps.greet()
    return outcome
}

export interface BrowserAudioWaitOptions {
    waitForParticipant: () => Promise<void>
    isReady: () => boolean
    ready: Promise<void>
    maxWaitMs: number
    /**
     * LiveKit holds every agent audio frame until the browser has subscribed to the agent's
     * track, while the reply text goes out at once. A reply requested before that subscription
     * shows up in the transcript but is not heard yet, and a manager who says "Алло?" into the
     * silence cancels it as unplayed. So the first line also waits for the subscription.
     */
    isSubscribed?: () => boolean
    subscribed?: Promise<void>
    maxSubscribeWaitMs?: number
    sleep?: (ms: number) => Promise<void>
}

export async function waitForBrowserAudio(options: BrowserAudioWaitOptions): Promise<void> {
    await options.waitForParticipant()
    const sleep = options.sleep ?? defaultSleep
    const waits: Promise<unknown>[] = []
    if (!options.isReady()) {
        waits.push(Promise.race([options.ready, sleep(options.maxWaitMs)]))
    }
    if (options.subscribed !== undefined && options.isSubscribed?.() !== true) {
        waits.push(Promise.race([options.subscribed, sleep(options.maxSubscribeWaitMs ?? options.maxWaitMs)]))
    }
    await Promise.all(waits)
}

export interface BrowserAudioReadyWaiter {
    /** Resolves to AGENT_AUDIO_SUBSCRIBED when the browser has subscribed to the agent audio. */
    waitForListener: () => Promise<typeof AGENT_AUDIO_SUBSCRIBED | undefined>
    dispose: () => void
}

export function createBrowserAudioReadyWaiter(ctx: JobContext, sessionId: string): BrowserAudioReadyWaiter {
    let browserAudioReady = false
    let resolveBrowserAudioReady!: () => void
    const browserAudioReadyPromise = new Promise<void>((resolve) => {
        resolveBrowserAudioReady = resolve
    })
    let agentAudioSubscribed = false
    let resolveAgentAudioSubscribed!: () => void
    const agentAudioSubscribedPromise = new Promise<void>((resolve) => {
        resolveAgentAudioSubscribed = resolve
    })
    const onBrowserAudioReady = (
        _payload: Uint8Array,
        participant?: ParticipantLike,
        _kind?: unknown,
        topic?: string,
    ): void => {
        if (
            topic !== VOICE_TOPIC_BROWSER_READY ||
            participant === undefined ||
            !isCalleeParticipant(participant, 'browser')
        ) {
            return
        }
        browserAudioReady = true
        resolveBrowserAudioReady()
    }
    const onLocalTrackSubscribed = (track: LocalTrack): void => {
        if (track.kind !== TrackKind.KIND_AUDIO) {
            return
        }
        agentAudioSubscribed = true
        resolveAgentAudioSubscribed()
    }
    ctx.room.on(RoomEvent.DataReceived, onBrowserAudioReady)
    ctx.room.on(RoomEvent.LocalTrackSubscribed, onLocalTrackSubscribed)

    return {
        waitForListener: async (): Promise<typeof AGENT_AUDIO_SUBSCRIBED | undefined> => {
            const startedAt = Date.now()
            await waitForBrowserAudio({
                waitForParticipant: async (): Promise<void> => {
                    await ctx.waitForParticipant()
                },
                isReady: () => browserAudioReady,
                ready: browserAudioReadyPromise,
                maxWaitMs: BROWSER_AUDIO_READY_WAIT_MS,
                isSubscribed: () => agentAudioSubscribed,
                subscribed: agentAudioSubscribedPromise,
                maxSubscribeWaitMs: AGENT_AUDIO_SUBSCRIBED_WAIT_MS,
            })
            log.info('greeting listener wait finished', {
                session_id: sessionId,
                browser_audio_ready: browserAudioReady,
                agent_audio_subscribed: agentAudioSubscribed,
                waited_ms: Date.now() - startedAt,
            })
            return agentAudioSubscribed ? AGENT_AUDIO_SUBSCRIBED : undefined
        },
        dispose: (): void => {
            ctx.room.off(RoomEvent.DataReceived, onBrowserAudioReady)
            ctx.room.off(RoomEvent.LocalTrackSubscribed, onLocalTrackSubscribed)
        },
    }
}

interface AgentFirstGreetingOptions {
    session: voice.AgentSession
    sessionId: string
    provider: RealtimeProvider
    promptSpeech: (instruction: string | undefined) => PromptedSpeech
    /** A full-duplex model is directed rather than asked, so it can hear a manager who is
     * already talking and answer them instead of greeting over them. */
    directSpeech: ((instruction: string) => PromptedSpeech) | null
    waitForListener: () => Promise<unknown>
    hasManagerSpoken: () => boolean
    settleMs?: number
    retryDelayMs?: number
}

/** How the opening line is requested: a full-duplex model is directed, every other model asked. */
export function promptOpening(
    options: Pick<AgentFirstGreetingOptions, 'provider' | 'promptSpeech' | 'directSpeech'>,
): PromptedSpeech {
    if (options.directSpeech !== null) {
        return options.directSpeech(GPT_LIVE_OPENING_INSTRUCTION)
    }
    return options.promptSpeech(options.provider === 'gemini' ? GEMINI_OPENING_INSTRUCTION : undefined)
}

export function startAgentFirstGreeting(options: AgentFirstGreetingOptions): void {
    let greeted = false
    let pendingGreeting: PromptedSpeech | null = null
    const dropUnplayedGreeting = (): void => {
        if (greeted || pendingGreeting === null) {
            return
        }
        try {
            pendingGreeting.interrupt()
        } catch (err: unknown) {
            log.warn('unplayed greeting interruption failed', {
                session_id: options.sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        }
        pendingGreeting = null
    }
    const cancelUnplayedGreeting = (event: { newState: voice.UserState }): void => {
        if (event.newState === 'speaking') {
            dropUnplayedGreeting()
        }
    }
    options.session.on(voice.AgentSessionEventTypes.UserStateChanged, cancelUnplayedGreeting)
    options.session.on(voice.AgentSessionEventTypes.AgentStateChanged, (event) => {
        if (event.newState === 'speaking') {
            greeted = true
            pendingGreeting = null
            options.session.off(
                voice.AgentSessionEventTypes.UserStateChanged,
                cancelUnplayedGreeting,
            )
        }
    })
    // A generation the model started on its own (GPT-Live opens one when its first audio arrives,
    // Gemini when it acts on the text prompt) is already on its way to the speaker: asking again
    // then would only make the client greet twice.
    let replyStarted = false
    options.session.on(voice.AgentSessionEventTypes.SpeechCreated, (event) => {
        if (!event.userInitiated) {
            replyStarted = true
        }
    })
    const retryDelayMs =
        options.retryDelayMs ??
        (options.directSpeech === null ? GREETING_RETRY_DELAY_MS : GPT_LIVE_GREETING_RETRY_DELAY_MS)
    const greetWithRetry = (attempt: number): void => {
        if (options.hasManagerSpoken()) {
            log.info('agent-first greeting skipped because the manager spoke first', {
                session_id: options.sessionId,
            })
            return
        }
        log.info('agent-first greeting requested', { session_id: options.sessionId, attempt })
        replyStarted = false
        pendingGreeting = promptOpening(options)
        setTimeout(() => {
            if (greeted) {
                return
            }
            if (replyStarted) {
                log.info('agent-first greeting is still on its way, not requested again', {
                    session_id: options.sessionId,
                    attempt,
                })
                return
            }
            if (options.hasManagerSpoken()) {
                log.info('agent-first greeting retry skipped because the manager spoke', {
                    session_id: options.sessionId,
                    attempt,
                })
                return
            }
            log.warn('agent-first greeting produced no reply in time', {
                session_id: options.sessionId,
                attempt,
            })
            if (attempt >= GREETING_MAX_ATTEMPTS) {
                return
            }
            dropUnplayedGreeting()
            greetWithRetry(attempt + 1)
        }, retryDelayMs)
    }
    void greetOnManagerJoin({
        waitForManager: options.waitForListener,
        greet: () => {
            greetWithRetry(1)
        },
        timeoutMs: GREETING_WAIT_TIMEOUT_MS,
        settleMs: options.settleMs ?? GREETING_MEDIA_SETTLE_MS,
        subscribedSettleMs: options.settleMs ?? GREETING_SUBSCRIBED_SETTLE_MS,
        onOutcome: (outcome) => {
            if (outcome === 'greeted') {
                return
            }
            log.warn('greeting without a confirmed manager', {
                session_id: options.sessionId,
                outcome,
            })
        },
    })
}

interface ResumeGreetingOptions {
    sessionId: string
    waitForListener: () => Promise<unknown>
    greet: () => void
}

export function startResumeGreeting(options: ResumeGreetingOptions): void {
    void greetOnManagerJoin({
        waitForManager: options.waitForListener,
        greet: options.greet,
        timeoutMs: GREETING_WAIT_TIMEOUT_MS,
        settleMs: GREETING_MEDIA_SETTLE_MS,
        subscribedSettleMs: GREETING_SUBSCRIBED_SETTLE_MS,
        onOutcome: (outcome) => {
            if (outcome === 'greeted') {
                return
            }
            log.warn('resume reaction without a confirmed manager', {
                session_id: options.sessionId,
                outcome,
            })
        },
    })
}
