export const TOPIC_TRANSCRIPT = 'voice.transcript'
export const TOPIC_STATE = 'voice.state'
export const TOPIC_CONTROL = 'voice.control'
export const TOPIC_BROWSER_READY = 'voice.browser-ready'

export type Speaker = 'user' | 'agent'
export type EndReason = 'user_hangup' | 'agent_hangup' | 'timeout' | 'error'
export type AgentActivity = 'connecting' | 'listening' | 'thinking' | 'speaking'
export type UserActivity = 'silent' | 'speaking'

/** The server's clock. It stands still during a pause. */
export interface Timing {
    expires_at: string | null
    elapsed_seconds: number
    remaining_seconds: number
    paused: boolean
    abandoned: boolean
    resume_count: number
    resumes_left: number
}

export interface SessionView {
    id: string
    status: 'pending' | 'active' | 'paused' | 'ended' | 'failed'
    end_reason: EndReason | ''
    outcome: string
    duration_limit_seconds: number
    timing: Timing
}

export interface Connection {
    url: string
    token: string
    room: string
    identity: string
    expires_at: string
}

/** What `POST /v1/sessions` answers. The host's backend passes it to the browser unchanged. */
export type Started =
    | { status: 'ready'; session: SessionView; connection: Connection; client_token: string }
    | {
          status: 'queued'
          queue: { id: string; position: number; poll_after_seconds: number }
          client_token: string
      }

export type AgentMessage =
    | { type: 'transcript'; turn_index: number; speaker: Speaker; text: string; is_final: boolean; offset_ms: number }
    | { type: 'state'; agent: AgentActivity; user: UserActivity; paused: boolean; offset_ms: number }
    | { type: 'ended'; end_reason: EndReason; outcome: string; offset_ms: number }

export function isAgentMessage(value: unknown): value is AgentMessage {
    if (typeof value !== 'object' || value === null || !('type' in value)) {
        return false
    }
    return value.type === 'transcript' || value.type === 'state' || value.type === 'ended'
}
