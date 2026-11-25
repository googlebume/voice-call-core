import type { JobContext } from '@livekit/agents'
import { RoomEvent, type Room } from '@livekit/rtc-node'
import type { WorkerConfig } from './config.js'
import { log } from './logger.js'
import {
    ActiveCallWaiter,
    PHONE_LINE_SETTLE_MS,
    isCallEnded,
    isCalleeParticipant,
    type ActiveCallWait,
} from './phone.js'
import type { ParticipantLike } from './presence.js'
import { reportEventWithRetry, type SessionChannel } from './session-config.js'

export const AGENT_READY_REPORT_BACKOFF_MS = [250, 500, 1_000, 2_000] as const

export interface PhoneCallStartOptions {
    room: Room
    channel: SessionChannel
    connect: () => Promise<void>
    postAgentReady: () => Promise<void>
    onShutdown: (callback: () => void) => void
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
    }
    const onDisconnected = (): void => {
        close('room_closed')
    }
    options.room.on(RoomEvent.ParticipantConnected, onParticipant)
    options.room.on(RoomEvent.ParticipantAttributesChanged, onAttributes)
    options.room.on(RoomEvent.Disconnected, onDisconnected)
    for (const participant of options.room.remoteParticipants.values()) {
        waiter.onParticipant(participant)
    }
    await options.postAgentReady()
    const result = await waiter.result
    options.room.off(RoomEvent.ParticipantConnected, onParticipant)
    options.room.off(RoomEvent.ParticipantAttributesChanged, onAttributes)
    if (result !== 'active') {
        options.room.off(RoomEvent.Disconnected, onDisconnected)
        return result
    }
    await (options.sleep ?? defaultSleep)(options.settleMs ?? PHONE_LINE_SETTLE_MS)
    options.room.off(RoomEvent.Disconnected, onDisconnected)
    return closedBy ?? 'active'
}

interface StartPhoneCallOptions {
    ctx: JobContext
    config: WorkerConfig
    sessionId: string
    channel: SessionChannel
}

export async function startPhoneCallOrStop(options: StartPhoneCallOptions): Promise<boolean> {
    const { ctx, config, sessionId, channel } = options
    const result = await awaitPhoneCallStart({
        room: ctx.room,
        channel,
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
    if (result === 'room_closed') {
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
