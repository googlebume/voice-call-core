import { voice } from '@livekit/agents'
import { log } from './logger.js'

export interface FirstTokenTimes {
    firstResponseChunkAt: number
    utteranceStartedAt: number | null
    utteranceEndedAt: number | null
    lastUserTranscriptAt: number | null
}

export function firstTokenLatencyFields(times: FirstTokenTimes): Record<string, number> {
    const fields: Record<string, number> = {}
    if (times.utteranceStartedAt !== null) {
        fields['first_token_from_start_ms'] = times.firstResponseChunkAt - times.utteranceStartedAt
    }
    if (times.utteranceEndedAt !== null) {
        fields['first_token_ms'] = times.firstResponseChunkAt - times.utteranceEndedAt
    }
    if (times.lastUserTranscriptAt !== null) {
        fields['first_token_after_user_text_ms'] = times.firstResponseChunkAt - times.lastUserTranscriptAt
    }
    return fields
}

export class LatencyTracker {
    private readonly sessionId: string
    private utteranceStartedAt: number | null = null
    private utteranceEndedAt: number | null = null
    private firstResponseChunkAt: number | null = null
    private lastUserTranscriptAt: number | null = null

    constructor(session: voice.AgentSession, sessionId: string) {
        this.sessionId = sessionId
        session.on(voice.AgentSessionEventTypes.UserStateChanged, (event) => {
            this.handleUserStateChanged(event.newState)
        })
        session.on(voice.AgentSessionEventTypes.AgentStateChanged, (event) => {
            this.handleAgentStateChanged(event.newState)
        })
    }

    onUserTranscript(): void {
        this.lastUserTranscriptAt = Date.now()
    }

    private handleUserStateChanged(state: voice.UserState): void {
        if (state === 'speaking') {
            this.utteranceStartedAt = Date.now()
            this.utteranceEndedAt = null
            this.firstResponseChunkAt = null
            return
        }

        if (state === 'listening' && this.utteranceStartedAt !== null && this.utteranceEndedAt === null) {
            this.utteranceEndedAt = Date.now()
        }
    }

    private handleAgentStateChanged(state: voice.AgentState): void {
        if (state === 'speaking' && this.firstResponseChunkAt === null) {
            this.firstResponseChunkAt = Date.now()
            this.logFirstTokenLatency()
            return
        }

        if (state !== 'speaking' && this.firstResponseChunkAt !== null) {
            log.info('agent speech duration', {
                session_id: this.sessionId,
                speech_ms: Date.now() - this.firstResponseChunkAt,
            })
            this.firstResponseChunkAt = null
        }
    }

    private logFirstTokenLatency(): void {
        if (this.firstResponseChunkAt === null) {
            return
        }

        log.info('latency first_token', {
            session_id: this.sessionId,
            ...firstTokenLatencyFields({
                firstResponseChunkAt: this.firstResponseChunkAt,
                utteranceStartedAt: this.utteranceStartedAt,
                utteranceEndedAt: this.utteranceEndedAt,
                lastUserTranscriptAt: this.lastUserTranscriptAt,
            }),
        })
        this.lastUserTranscriptAt = null
    }
}
