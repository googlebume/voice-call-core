import type { JobContext } from '@livekit/agents'
import { RoomEvent, type Room } from '@livekit/rtc-node'
import type { WorkerConfig } from './config.js'
import type { VoiceEndReason } from './contracts.js'
import { log } from './logger.js'
import {
    ActiveCallWaiter,
    PHONE_LINE_SETTLE_MS,
    isCallEnded,
    isCalleeParticipant,
    type ActiveCallWait,
} from './phone.js'
import type { ParticipantLike } from './presence.js'
import { reportEventWithRetry, type CallDirection, type SessionChannel } from './session-config.js'

export const AGENT_READY_REPORT_BACKOFF_MS = [250, 500, 1_000, 2_000] as const

export interface PhoneCallStartOptions {
    room: Room
    channel: SessionChannel
    connect: () => Promise<void>
    postAgentReady: () => Promise<void>
    onShutdown: (callback: () => void) => void
    onActive?: () => void
    /** Set for an incoming call: its caller may hang up before the answer, a callee cannot. */
    inbound?: boolean
    settleMs?: number
    sleep?: (ms: number) => Promise<void>
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms)
    })
}

export async function awaitPhoneCallStart(options: PhoneCallStartOptions): Promise<ActiveCallWait> {
    const waiter = new ActiveCallWaiter(options.channel)
    let closedBy: Exclude<ActiveCallWait, 'active'> | null = null
    const close = (reason: Exclude<ActiveCallWait, 'active'>): void => {
        if (closedBy === null) {
            closedBy = reason
        }
        waiter.close(reason)
    }
    options.onShutdown(() => {
        close('shutdown')
    })
    await options.connect()
    if (closedBy !== null) {
        return closedBy
    }
    const onParticipant = (participant: ParticipantLike): void => {
        waiter.onParticipant(participant)
    }
    const onAttributes = (_changed: Record<string, string>, participant: ParticipantLike): void => {
        waiter.onParticipant(participant)
        if (options.inbound === true && isCalleeParticipant(participant, options.channel) && isCallEnded(participant)) {
            close('caller_left')
        }
    }
    const onParticipantLeft = (participant: ParticipantLike): void => {
        if (options.inbound === true && isCalleeParticipant(participant, options.channel)) {
            close('caller_left')
        }
    }
    const onDisconnected = (): void => {
        close('room_closed')
    }
    options.room.on(RoomEvent.ParticipantDisconnected, onParticipantLeft)
    options.room.on(RoomEvent.ParticipantConnected, onParticipant)
    options.room.on(RoomEvent.ParticipantAttributesChanged, onAttributes)
    options.room.on(RoomEvent.Disconnected, onDisconnected)
    const present = [...options.room.remoteParticipants.values()]
    for (const participant of present) {
        waiter.onParticipant(participant)
    }
    // The server took the call because the caller was here; gone by now means they hung up.
    if (options.inbound === true && !present.some((participant) => isCalleeParticipant(participant, options.channel))) {
        close('caller_left')
    }
    await options.postAgentReady()
    const result = await waiter.result
    options.room.off(RoomEvent.ParticipantConnected, onParticipant)
    options.room.off(RoomEvent.ParticipantAttributesChanged, onAttributes)
    if (result !== 'active') {
        options.room.off(RoomEvent.ParticipantDisconnected, onParticipantLeft)
        options.room.off(RoomEvent.Disconnected, onDisconnected)
        return result
    }
    options.onActive?.()
    await (options.sleep ?? defaultSleep)(options.settleMs ?? PHONE_LINE_SETTLE_MS)
    options.room.off(RoomEvent.ParticipantDisconnected, onParticipantLeft)
    options.room.off(RoomEvent.Disconnected, onDisconnected)
    return closedBy ?? 'active'
}

interface StartPhoneCallOptions {
    ctx: JobContext
    config: WorkerConfig
    sessionId: string
    channel: SessionChannel
    direction?: CallDirection
    onActive?: () => void
}

export async function startPhoneCallOrStop(options: StartPhoneCallOptions): Promise<boolean> {
    const { ctx, config, sessionId, channel } = options
    const inbound = options.direction === 'inbound'
    const result = await awaitPhoneCallStart({
        room: ctx.room,
        channel,
        inbound,
        ...(options.onActive === undefined ? {} : { onActive: options.onActive }),
        connect: () => ctx.connect(),
        postAgentReady: async (): Promise<void> => {
            const delivery = await reportEventWithRetry(
                config,
                sessionId,
                { event: 'agent_ready', occurred_at: new Date().toISOString() },
                { backoffMs: AGENT_READY_REPORT_BACKOFF_MS },
            )
            if (delivery !== 'delivered') {
                log.warn('agent_ready report not delivered', { session_id: sessionId, delivery })
            }
        },
        onShutdown: (callback) => {
            ctx.addShutdownCallback(async (): Promise<void> => {
                callback()
            })
        },
    })
    if (result === 'active') {
        log.info('phone call is active', { session_id: sessionId, channel })
        return true
    }
    log.info('phone call ended before it was active, stopping the job', {
        session_id: sessionId,
        channel,
        reason: result,
    })
    if (inbound) {
        // Nobody on the server watches a ringing call, so its end is reported from here.
        await reportEventWithRetry(
            config,
            sessionId,
            { event: 'ended', occurred_at: new Date().toISOString(), end_reason: 'user_hangup' },
            { backoffMs: AGENT_READY_REPORT_BACKOFF_MS },
        )
    }
    if (result === 'room_closed' || result === 'caller_left') {
        ctx.shutdown('call_not_active')
    }
    return false
}

export interface CalleeHangupHandle {
    readonly waiting: boolean
    stop: () => void
}

export type PhoneHangupSource = 'participant_left' | 'sip_hangup' | 'room_closed' | 'callee_missing'

interface CalleeHangupOptions {
    room: Room
    channel: SessionChannel
    sessionId: string
    onHangup: (source: PhoneHangupSource) => void
}

export function attachCalleeHangup(options: CalleeHangupOptions): CalleeHangupHandle {
    const { room, channel } = options
    const calleeIdentities = new Set<string>()
    for (const participant of room.remoteParticipants.values()) {
        if (isCalleeParticipant(participant, channel)) {
            calleeIdentities.add(participant.identity)
        }
    }
    const isCallee = (participant: ParticipantLike): boolean =>
        isCalleeParticipant(participant, channel) || calleeIdentities.has(participant.identity)
    let active = true
    const detach = (): void => {
        room.off(RoomEvent.ParticipantDisconnected, onParticipantLeft)
        room.off(RoomEvent.ParticipantAttributesChanged, onAttributes)
        room.off(RoomEvent.Disconnected, onRoomClosed)
    }
    const hangup = (source: PhoneHangupSource): void => {
        if (!active) {
            return
        }
        active = false
        detach()
        log.info('callee hung up', { session_id: options.sessionId, source })
        options.onHangup(source)
    }
    const onParticipantLeft = (participant: ParticipantLike): void => {
        if (isCallee(participant)) {
            hangup('participant_left')
        }
    }
    const onAttributes = (_changed: Record<string, string>, participant: ParticipantLike): void => {
        if (!isCallee(participant)) {
            return
        }
        calleeIdentities.add(participant.identity)
        if (isCallEnded(participant)) {
            hangup('sip_hangup')
        }
    }
    const onRoomClosed = (): void => {
        hangup('room_closed')
    }
    room.on(RoomEvent.ParticipantDisconnected, onParticipantLeft)
    room.on(RoomEvent.ParticipantAttributesChanged, onAttributes)
    room.on(RoomEvent.Disconnected, onRoomClosed)
    queueMicrotask(() => {
        if (!active) {
            return
        }
        for (const participant of room.remoteParticipants.values()) {
            if (isCalleeParticipant(participant, channel) && !isCallEnded(participant)) {
                return
            }
        }
        hangup('callee_missing')
    })
    return {
        waiting: false,
        stop: (): void => {
            if (!active) {
                return
            }
            active = false
            detach()
        },
    }
}

// The callee must not wait on a dead line for reports: hanging up gets a short, bounded slot.
export const PHONE_HANGUP_TIMEOUT_MS = 2_000
export const PHONE_TURN_REPORT_FLUSH_TIMEOUT_MS = 3_000
// Room deletion disconnects the job, whose shutdown then waits for the end report: hang-up,
// the turn flush above and the ended report itself.
export const PHONE_END_REPORT_WAIT_MS = 8_000

type BoundedOutcome = 'done' | 'failed' | 'timeout'

async function settleWithin(work: () => Promise<unknown>, ms: number): Promise<BoundedOutcome> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => {
            resolve('timeout')
        }, ms)
    })
    const finished = Promise.resolve()
        .then(work)
        .then(
            () => 'done' as const,
            () => 'failed' as const,
        )
    try {
        return await Promise.race([finished, timedOut])
    } finally {
        clearTimeout(timer)
    }
}

interface PhoneLineHangupOptions {
    sessionId: string
    deleteRoom: () => Promise<void>
    closeRealtime: () => Promise<void>
    timeoutMs?: number
}

/**
 * Hangs up the phone line from the agent's side: deleting the LiveKit room drops the SIP leg at
 * once, and the realtime session stops with it. Never throws and never takes longer than the bound,
 * so a LiveKit or provider hiccup cannot hold the end report or the shutdown.
 */
export function createPhoneLineHangup(options: PhoneLineHangupOptions): (reason: VoiceEndReason) => Promise<void> {
    const timeoutMs = options.timeoutMs ?? PHONE_HANGUP_TIMEOUT_MS
    let hangup: Promise<void> | null = null
    return (reason: VoiceEndReason): Promise<void> => {
        if (hangup !== null) {
            return hangup
        }
        const startedAtMs = Date.now()
        hangup = Promise.all([
            settleWithin(options.closeRealtime, timeoutMs),
            settleWithin(options.deleteRoom, timeoutMs),
        ]).then(([realtime, room]) => {
            const fields = {
                session_id: options.sessionId,
                end_reason: reason,
                realtime_close: realtime,
                room_delete: room,
                duration_ms: Date.now() - startedAtMs,
            }
            if (realtime === 'done' && room === 'done') {
                log.info('phone line hung up by the agent', fields)
            } else {
                log.warn('phone line hang-up incomplete, carrying on with the end', fields)
            }
        })
        return hangup
    }
}
