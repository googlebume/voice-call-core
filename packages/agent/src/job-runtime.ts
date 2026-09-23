import { voice, type JobContext } from '@livekit/agents'
import type { VoiceEndReason } from './contracts.js'
import type { VoiceAgentActivity } from './contracts.js'
import { log } from './logger.js'
import {
    DEFAULT_MANAGER_ABSENCE_GRACE_MS,
    MAX_MANAGER_ABSENCE_GRACE_MS,
    MIN_MANAGER_ABSENCE_GRACE_MS,
} from './runtime-constants.js'

export interface JobMetadata {
    session_id: string
    model?: string
    voice?: string
}

export interface StartedJob {
    metadata: JobMetadata
    roomName: string
    sessionId: string
}

export function startJobOrStop(ctx: JobContext): StartedJob | null {
    const roomName = ctx.room.name ?? ''
    const metadata = parseJobMetadata(ctx.job.metadata)
    if (metadata === null) {
        log.error('invalid job metadata', { room: roomName })
        ctx.shutdown('invalid_metadata')
        return null
    }
    const sessionId = metadata.session_id
    log.info('job received', { session_id: sessionId, room: roomName })
    return { metadata, roomName, sessionId }
}

export class JobLifecycle {
    private endedReported = false
    private detached = false

    constructor(private readonly sessionId: string) {}

    get ended(): boolean {
        return this.endedReported
    }

    get isDetached(): boolean {
        return this.detached
    }

    markEnded = (reason: VoiceEndReason): void => {
        if (this.endedReported) {
            return
        }
        this.endedReported = true
        log.info('session ending', { session_id: this.sessionId, end_reason: reason })
    }

    markDetached = (): void => {
        this.detached = true
        log.info('session detached, waiting for the manager to come back', {
            session_id: this.sessionId,
        })
    }
}

export function parseJobMetadata(raw: string): JobMetadata | null {
    try {
        const parsed = JSON.parse(raw) as unknown
        if (typeof parsed !== 'object' || parsed === null) {
            return null
        }
        const record = parsed as Record<string, unknown>
        const sessionId = record['session_id']
        if (typeof sessionId !== 'string' || sessionId.trim() === '') {
            return null
        }
        const result: JobMetadata = { session_id: sessionId.trim() }
        if (typeof record['model'] === 'string') {
            result.model = record['model']
        }
        if (typeof record['voice'] === 'string') {
            result.voice = record['voice']
        }
        return result
    } catch {
        return null
    }
}

/** Вікно очікування приходить із бекенда; локальні межі - страховка від зіпсованого конфіга. */
export function resolveAbsenceGraceMs(seconds: number): number {
    if (!Number.isFinite(seconds) || seconds <= 0) {
        return DEFAULT_MANAGER_ABSENCE_GRACE_MS
    }
    const ms = seconds * 1000
    if (ms < MIN_MANAGER_ABSENCE_GRACE_MS) {
        return MIN_MANAGER_ABSENCE_GRACE_MS
    }
    if (ms > MAX_MANAGER_ABSENCE_GRACE_MS) {
        return MAX_MANAGER_ABSENCE_GRACE_MS
    }
    return ms
}

export function mapAgentState(state: voice.AgentState): VoiceAgentActivity {
    if (state === 'initializing' || state === 'idle') {
        return 'connecting'
    }
    if (state === 'listening') {
        return 'listening'
    }
    if (state === 'thinking') {
        return 'thinking'
    }
    if (state === 'speaking') {
        return 'speaking'
    }
    log.warn('unknown agent state, defaulting to listening', { state })
    return 'listening'
}
