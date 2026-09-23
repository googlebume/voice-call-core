import type { JobContext } from '@livekit/agents'
import { RoomEvent } from '@livekit/rtc-node'
import { resolveAbsenceGraceMs } from './job-runtime.js'
import { log } from './logger.js'
import {
    ManagerPresence,
    isManagerParticipant,
    managerPresenceHandlers,
} from './presence.js'

interface AttachManagerPresenceOptions {
    room: JobContext['room']
    sessionId: string
    absenceGraceSeconds: number
    onAbsent: () => void
}

export function attachManagerPresence(options: AttachManagerPresenceOptions): ManagerPresence {
    const managerStillHere = (): boolean => {
        for (const participant of options.room.remoteParticipants.values()) {
            if (isManagerParticipant(participant)) {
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
