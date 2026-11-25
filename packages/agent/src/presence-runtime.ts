import type { JobContext } from '@livekit/agents'
import { RoomEvent } from '@livekit/rtc-node'
import { resolveAbsenceGraceMs } from './job-runtime.js'
import { log } from './logger.js'
import { isCalleeParticipant } from './phone.js'
import { ManagerPresence, managerPresenceHandlers } from './presence.js'
import type { SessionChannel } from './session-config.js'

interface AttachManagerPresenceOptions {
    room: JobContext['room']
    sessionId: string
    absenceGraceSeconds: number
    channel: SessionChannel
    onAbsent: () => void
}

export function attachManagerPresence(options: AttachManagerPresenceOptions): ManagerPresence {
    const managerStillHere = (): boolean => {
        for (const participant of options.room.remoteParticipants.values()) {
            if (isCalleeParticipant(participant, options.channel)) {
                return true
            }
        }
        return false
    }
    const graceMs = resolveAbsenceGraceMs(options.absenceGraceSeconds)
    const presence = new ManagerPresence({
        graceMs,
        isManagerPresent: managerStillHere,
        onAbsent: options.onAbsent,
    })
    const handlers = managerPresenceHandlers(presence, {
        hasManager: managerStillHere,
        isManager: (participant) => isCalleeParticipant(participant, options.channel),
        onLeft: () => {
            log.info('manager left the room, waiting for a re-join', {
                session_id: options.sessionId,
                grace_ms: graceMs,
            })
        },
        onReturned: () => {
            log.info('manager came back, the call continues', { session_id: options.sessionId })
        },
    })
    options.room.on(RoomEvent.ParticipantDisconnected, handlers.onParticipantDisconnected)
    options.room.on(RoomEvent.ParticipantConnected, handlers.onParticipantConnected)
    return presence
}
