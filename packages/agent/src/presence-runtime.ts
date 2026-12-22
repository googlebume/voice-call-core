import type { JobContext } from '@livekit/agents'
import { RoomEvent } from '@livekit/rtc-node'
import { resolveAbsenceGraceMs } from './job-runtime.js'
import { log } from './logger.js'
import { isCalleeParticipant } from './phone.js'
import { UserPresence, userPresenceHandlers } from './presence.js'
import type { SessionChannel } from './session-config.js'

interface AttachUserPresenceOptions {
    room: JobContext['room']
    sessionId: string
    absenceGraceSeconds: number
    channel: SessionChannel
    onAbsent: () => void
}

export function attachUserPresence(options: AttachUserPresenceOptions): UserPresence {
    const userStillHere = (): boolean => {
        for (const participant of options.room.remoteParticipants.values()) {
            if (isCalleeParticipant(participant, options.channel)) {
                return true
            }
        }
        return false
    }
    const graceMs = resolveAbsenceGraceMs(options.absenceGraceSeconds)
    const presence = new UserPresence({
        graceMs,
        isUserPresent: userStillHere,
        onAbsent: options.onAbsent,
    })
    const handlers = userPresenceHandlers(presence, {
        hasUser: userStillHere,
        isUser: (participant) => isCalleeParticipant(participant, options.channel),
        onLeft: () => {
            log.info('user left the room, waiting for a re-join', {
                session_id: options.sessionId,
                grace_ms: graceMs,
            })
        },
        onReturned: () => {
            log.info('user came back, the call continues', { session_id: options.sessionId })
        },
    })
    options.room.on(RoomEvent.ParticipantDisconnected, handlers.onParticipantDisconnected)
    options.room.on(RoomEvent.ParticipantConnected, handlers.onParticipantConnected)
    return presence
}
