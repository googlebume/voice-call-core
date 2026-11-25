import { ParticipantKind } from '@livekit/rtc-node'
import { isManagerParticipant, type ParticipantLike } from './presence.js'
import type { SessionChannel } from './session-config.js'

export const PHONE_FIRST_WORDS_WAIT_MS = 2_500
export const PHONE_LINE_SETTLE_MS = 300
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

export interface PhoneFirstWordsOptions {
    hasCalleeSpoken: () => boolean
    sendFirstLine: () => void
    waitMs?: number
    setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
    clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
}

export function schedulePhoneFirstWords(options: PhoneFirstWordsOptions): () => void {
    const setTimer = options.setTimer ?? ((fn: () => void, ms: number): ReturnType<typeof setTimeout> => setTimeout(fn, ms))
    const clearTimer = options.clearTimer ?? ((timer: ReturnType<typeof setTimeout>): void => {
        clearTimeout(timer)
    })
    let pending = true
    const timer = setTimer(() => {
        if (!pending) {
            return
        }
        pending = false
        if (options.hasCalleeSpoken()) {
            return
        }
        options.sendFirstLine()
    }, options.waitMs ?? PHONE_FIRST_WORDS_WAIT_MS)
    return (): void => {
        if (!pending) {
            return
        }
        pending = false
        clearTimer(timer)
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
