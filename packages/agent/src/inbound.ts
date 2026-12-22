import type { JobContext } from '@livekit/agents'
import { RoomEvent, type Room } from '@livekit/rtc-node'
import type { WorkerConfig } from './config.js'
import { log } from './logger.js'
import { isCallEnded, isCalleeParticipant } from './phone.js'
import type { ParticipantLike } from './presence.js'

/** What the agent knows about an incoming call before anybody has answered it. */
export interface InboundArrival {
    lineId: string
    room: string
    participantIdentity: string
    from: string
    to: string
    sipCallId: string
}

// LiveKit starts the job and lets the caller into the room at the same moment.
export const CALLER_WAIT_MS = 15_000
const DECISION_TIMEOUT_MS = 10_000
const DECISION_BACKOFF_MS = [300, 1_000, 2_000] as const

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms)
    })
}

/** Waits for the SIP participant; null when nobody came or the caller has already hung up. */
export async function waitForCaller(room: Room, timeoutMs = CALLER_WAIT_MS): Promise<ParticipantLike | null> {
    const isCaller = (participant: ParticipantLike): boolean => isCalleeParticipant(participant, 'phone')
    return new Promise((resolve) => {
        const finish = (participant: ParticipantLike | null): void => {
            clearTimeout(timer)
            room.off(RoomEvent.ParticipantConnected, onConnected)
            room.off(RoomEvent.Disconnected, onClosed)
            resolve(participant !== null && isCallEnded(participant) ? null : participant)
        }
        const onConnected = (participant: ParticipantLike): void => {
            if (isCaller(participant)) {
                finish(participant)
            }
        }
        const onClosed = (): void => {
            finish(null)
        }
        const timer = setTimeout(onClosed, timeoutMs)
        room.on(RoomEvent.ParticipantConnected, onConnected)
        room.on(RoomEvent.Disconnected, onClosed)
        const present = [...room.remoteParticipants.values()].find(isCaller)
        if (present !== undefined) {
            finish(present)
        }
    })
}

export function describeArrival(lineId: string, room: string, caller: ParticipantLike): InboundArrival {
    const attributes = caller.attributes ?? {}
    return {
        lineId,
        room,
        participantIdentity: caller.identity,
        from: attributes['sip.phoneNumber'] ?? '',
        to: attributes['sip.trunkPhoneNumber'] ?? '',
        // The room belongs to this call alone, so its name identifies the call just as well.
        sipCallId: attributes['sip.callID'] || room,
    }
}

/** Asks the server who this is and which session to hold. Null means: hang up unanswered. */
export async function decideInbound(
    config: WorkerConfig,
    arrival: InboundArrival,
    wait: (ms: number) => Promise<void> = sleep,
): Promise<string | null> {
    if (config.backend !== undefined) {
        return (await config.backend.acceptInbound?.(arrival)) ?? null
    }
    for (let attempt = 0; ; attempt += 1) {
        let problem: string
        try {
            const response = await fetch(`${config.coreUrl}/internal/v1/inbound-calls`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Internal-Token': config.internalToken },
                body: JSON.stringify({
                    line_id: arrival.lineId,
                    room: arrival.room,
                    participant_identity: arrival.participantIdentity,
                    from: arrival.from,
                    to: arrival.to,
                    sip_call_id: arrival.sipCallId,
                }),
                signal: AbortSignal.timeout(DECISION_TIMEOUT_MS),
            })
            if (response.ok) {
                const answer = (await response.json()) as { accepted?: unknown; session_id?: unknown; reason?: unknown }
                if (answer.accepted === true && typeof answer.session_id === 'string') {
                    return answer.session_id
                }
                log.info('inbound call refused by the server', { line_id: arrival.lineId, reason: String(answer.reason) })
                return null
            }
            problem = `HTTP ${response.status}`
            if (response.status < 500 && response.status !== 429) {
                log.error('inbound call not accepted', { line_id: arrival.lineId, error: problem })
                return null
            }
        } catch (err) {
            problem = err instanceof Error ? err.message : String(err)
        }
        const delay = DECISION_BACKOFF_MS[attempt]
        log.warn('inbound decision failed', { line_id: arrival.lineId, attempt: attempt + 1, error: problem })
        if (delay === undefined) {
            return null
        }
        await wait(delay)
    }
}

/**
 * The start of an incoming call. The phone keeps ringing all this time: LiveKit answers only when
 * the agent publishes audio. So a refused caller hears no answer and pays nothing.
 */
export async function acceptInboundOrStop(
    ctx: JobContext,
    config: WorkerConfig,
    lineId: string,
): Promise<string | null> {
    await ctx.connect()
    const room = ctx.room.name ?? ''
    log.info('inbound job received', { line_id: lineId, room })
    const caller = await waitForCaller(ctx.room)
    let sessionId: string | null = null
    if (caller !== null) {
        try {
            sessionId = await decideInbound(config, describeArrival(lineId, room, caller))
        } catch (err) {
            log.error('inbound decision failed', { line_id: lineId, error: err instanceof Error ? err.message : String(err) })
        }
    }
    if (sessionId === null) {
        await ctx.deleteRoom().catch((err: unknown) => {
            log.warn('room of a refused call not deleted', { room, error: err instanceof Error ? err.message : String(err) })
        })
        ctx.shutdown(caller === null ? 'caller_missing' : 'inbound_refused')
    }
    return sessionId
}
