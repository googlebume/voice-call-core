import { ParticipantKind } from '@livekit/rtc-node'
import { log, type LogFields } from './logger.js'
import { isManagerParticipant, type ParticipantLike } from './presence.js'
import { isGptLiveModel } from './realtime-capabilities.js'
import type { RealtimeProvider } from './realtime-model.js'
import {
    GREETING_MAX_ATTEMPTS,
    PHONE_OPENING_INSTRUCTION,
} from './runtime-constants.js'
import type { AgentSessionConfig, SessionChannel } from './session-config.js'
import type { PromptedSpeech, PromptSpeechController } from './speech-prompt.js'

export const PHONE_LINE_SETTLE_MS = 300
// Two greeting attempts and their playout fit well inside; past it the callee is heard regardless.
export const PHONE_FIRST_LINE_MAX_HOLD_MS = 25_000
// The realtime session of a call is opened during ringing, so the cold-handshake reason behind
// GREETING_RETRY_DELAY_MS does not apply. A prewarmed Gemini still took 6.9 s to answer the opening
// on dev calls, and a retry at 6 s cannot be taken back: the model then spoke the opening twice.
export const PHONE_FIRST_LINE_RETRY_MS = 10_000
export const LINE_CHECK_SENTENCE = 'Це тестовий дзвінок платформи Переконай. Лінія працює. До побачення.'
export const LINE_CHECK_END_DELAY_MS = 1_000
export const LINE_CHECK_SPEECH_MAX_MS = 15_000
export const SIP_CALL_STATUS_ATTRIBUTE = 'sip.callStatus'
export const SIP_CALL_STATUS_ACTIVE = 'active'
export const SIP_CALL_STATUS_ENDED: ReadonlySet<string> = new Set(['hangup', 'disconnected'])

export function isPhoneChannel(channel: SessionChannel): boolean {
    return channel === 'phone' || channel === 'line_check'
}

export function acceptsControlMessages(channel: SessionChannel): boolean {
    return !isPhoneChannel(channel)
}

export function isCalleeParticipant(participant: ParticipantLike, channel: SessionChannel): boolean {
    if (!isPhoneChannel(channel)) {
        return isManagerParticipant(participant)
    }
    return participant.info.kind === ParticipantKind.SIP
}

export function isCallActive(participant: ParticipantLike): boolean {
    return participant.attributes?.[SIP_CALL_STATUS_ATTRIBUTE] === SIP_CALL_STATUS_ACTIVE
}

export function isCallEnded(participant: ParticipantLike): boolean {
    const status = participant.attributes?.[SIP_CALL_STATUS_ATTRIBUTE]
    return status !== undefined && SIP_CALL_STATUS_ENDED.has(status)
}

export function lineCheckInstruction(sentence: string): string {
    return `Say exactly this sentence in Ukrainian, word for word, and nothing else: «${sentence}»`
}

/**
 * A provider billed by tokens costs nothing while its session waits with the input muted, so it is
 * opened during ringing. GPT-Live bills every connected second and keeps connecting after the answer.
 */
export function prewarmsRealtime(config: Pick<AgentSessionConfig, 'provider' | 'realtimeModel'>): boolean {
    return config.provider === 'gemini' || !isGptLiveModel(config.realtimeModel)
}

/**
 * Asks for the opening line so that a callee's overlapping "Алло" cannot cut it short. The client
 * dialed, so it opens with who it is and why it calls, whatever the provider.
 */
export function requestPhoneOpening(_provider: RealtimeProvider, prompt: PromptSpeechController['prompt']): PromptedSpeech {
    return prompt(PHONE_OPENING_INSTRUCTION, { allowInterruptions: false })
}

export interface PhoneFirstLineOptions {
    sessionId: string
    request: () => PromptedSpeech
    setInputEnabled: (enabled: boolean) => void
    onRequested?: () => void
    retryAfterMs?: number
    maxAttempts?: number
    maxHoldMs?: number
    setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
    clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
}

export interface PhoneFirstLine {
    onAgentState: (state: string) => void
    dispose: () => void
}

/**
 * Speaks the opening line the moment the call is active. The callee is not heard until that line
 * has been spoken: an "Алло" over it would otherwise reach the model as a turn of its own and get a
 * second greeting in reply. A retry is safe for the same reason - nothing the callee said can race it.
 */
export function startPhoneFirstLine(options: PhoneFirstLineOptions): PhoneFirstLine {
    const setTimer = options.setTimer ?? ((fn: () => void, ms: number): ReturnType<typeof setTimeout> => setTimeout(fn, ms))
    const clearTimer = options.clearTimer ?? ((timer: ReturnType<typeof setTimeout>): void => {
        clearTimeout(timer)
    })
    const maxAttempts = options.maxAttempts ?? GREETING_MAX_ATTEMPTS
    let attempts = 0
    let spoke = false
    let done = false
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let holdTimer: ReturnType<typeof setTimeout> | null = null
    const clearTimers = (): void => {
        if (retryTimer !== null) {
            clearTimer(retryTimer)
            retryTimer = null
        }
        if (holdTimer !== null) {
            clearTimer(holdTimer)
            holdTimer = null
        }
    }
    const release = (): void => {
        if (done) {
            return
        }
        done = true
        clearTimers()
        options.setInputEnabled(true)
    }
    const attempt = (): void => {
        attempts += 1
        try {
            options.request()
        } catch (err: unknown) {
            log.warn('phone first line request failed', {
                session_id: options.sessionId,
                attempt: attempts,
                error: err instanceof Error ? err.message : String(err),
            })
            release()
            return
        }
        if (attempts === 1) {
            options.onRequested?.()
        }
        retryTimer = setTimer(() => {
            retryTimer = null
            if (spoke || done) {
                return
            }
            log.warn('phone first line produced no reply in time', { session_id: options.sessionId, attempt: attempts })
            if (attempts < maxAttempts) {
                attempt()
            }
        }, options.retryAfterMs ?? PHONE_FIRST_LINE_RETRY_MS)
    }
    options.setInputEnabled(false)
    holdTimer = setTimer(() => {
        holdTimer = null
        if (!done) {
            log.warn('phone first line did not finish in time, the callee is heard again', {
                session_id: options.sessionId,
            })
        }
        release()
    }, options.maxHoldMs ?? PHONE_FIRST_LINE_MAX_HOLD_MS)
    attempt()
    return {
        onAgentState: (state: string): void => {
            if (done) {
                return
            }
            if (state === 'speaking') {
                spoke = true
                return
            }
            if (spoke) {
                release()
            }
        },
        dispose: (): void => {
            done = true
            clearTimers()
        },
    }
}

export type PhoneTimingEvent =
    | 'call_active'
    | 'realtime_ready'
    | 'first_line_requested'
    | 'first_agent_audio'
    | 'started_reported'

/** One `phone_timing` log line per milestone, so the gap from the answer to the first word is measurable. */
export class PhoneTiming {
    private activeAtMs: number | null = null
    private readonly seen = new Set<PhoneTimingEvent>()

    constructor(
        private readonly sessionId: string,
        private readonly prewarmed: boolean,
        private readonly now: () => number = Date.now,
        private readonly write: (fields: LogFields) => void = (fields): void => {
            log.info('phone_timing', fields)
        },
    ) {}

    mark(event: PhoneTimingEvent): void {
        if (this.seen.has(event)) {
            return
        }
        this.seen.add(event)
        const atMs = this.now()
        if (event === 'call_active') {
            this.activeAtMs = atMs
        }
        this.write({
            session_id: this.sessionId,
            event,
            at_ms: atMs,
            at: new Date(atMs).toISOString(),
            since_call_active_ms: this.activeAtMs === null ? null : atMs - this.activeAtMs,
            prewarmed: this.prewarmed,
        })
    }
}

export type ActiveCallWait = 'active' | 'room_closed' | 'shutdown'

export class ActiveCallWaiter {
    readonly result: Promise<ActiveCallWait>
    private resolveResult: (value: ActiveCallWait) => void = () => undefined
    private settledWith: ActiveCallWait | null = null

    constructor(private readonly channel: SessionChannel) {
        this.result = new Promise<ActiveCallWait>((resolve) => {
            this.resolveResult = resolve
        })
    }

    get settled(): ActiveCallWait | null {
        return this.settledWith
    }

    onParticipant(participant: ParticipantLike): void {
        if (isCalleeParticipant(participant, this.channel) && isCallActive(participant)) {
            this.settle('active')
        }
    }

    close(reason: Exclude<ActiveCallWait, 'active'>): void {
        this.settle(reason)
    }

    private settle(value: ActiveCallWait): void {
        if (this.settledWith !== null) {
            return
        }
        this.settledWith = value
        this.resolveResult(value)
    }
}
