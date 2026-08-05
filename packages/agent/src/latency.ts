import { voice } from '@livekit/agents'
import { log } from './logger.js'

export class LatencyTracker {
    private readonly sessionId: string
    private utteranceStartedAt: number | null = null
    private utteranceEndedAt: number | null = null
    private firstResponseChunkAt: number | null = null

    constructor(session: voice.AgentSession, sessionId: string) {
        this.sessionId = sessionId
        session.on(voice.AgentSessionEventTypes.UserStateChanged, (event) => {
            this.handleUserStateChanged(event.newState)
        })
        session.on(voice.AgentSessionEventTypes.AgentStateChanged, (event) => {
            this.handleAgentStateChanged(event.newState)
        })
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
            const responseMs = Date.now() - this.firstResponseChunkAt
            log.info('latency response', {
                session_id: this.sessionId,
                response_ms: responseMs,
            })
            this.firstResponseChunkAt = null
        }
    }

    private logFirstTokenLatency(): void {
        if (this.firstResponseChunkAt === null) {
            return
        }

        const fields: Record<string, string | number> = {
            session_id: this.sessionId,
        }

        if (this.utteranceStartedAt !== null) {
            fields['first_token_from_start_ms'] = this.firstResponseChunkAt - this.utteranceStartedAt
        }
        if (this.utteranceEndedAt !== null) {
            fields['first_token_ms'] = this.firstResponseChunkAt - this.utteranceEndedAt
        }

        log.info('latency first_token', fields)
    }
}
