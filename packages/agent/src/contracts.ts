export const VOICE_TOPIC_TRANSCRIPT = 'trainer.transcript'
export const VOICE_TOPIC_STATE = 'trainer.state'
export const VOICE_TOPIC_CONTROL = 'trainer.control'
export const VOICE_TOPIC_BROWSER_READY = 'trainer.browser-ready'

export type VoiceTurnSpeaker = 'manager' | 'client'
export type VoiceEndReason = 'user_hangup' | 'agent_hangup' | 'timeout' | 'error'
export type VoiceSessionOutcome = '' | 'deal' | 'refusal' | 'timeout' | 'brief_ready' | 'not_enough_data'
export type VoiceAgentActivity = 'connecting' | 'listening' | 'thinking' | 'speaking'
export type VoiceUserActivity = 'silent' | 'speaking'
export type VoiceControlAction = 'pause' | 'resume' | 'end'

export interface VoiceTranscriptMessage {
    type: 'transcript'
    turn_index: number
    speaker: VoiceTurnSpeaker
    text: string
    is_final: boolean
    offset_ms: number
}

export interface VoiceStateMessage {
    type: 'state'
    agent: VoiceAgentActivity
    user: VoiceUserActivity
    paused: boolean
    offset_ms: number
}

export interface VoiceEndedMessage {
    type: 'ended'
    end_reason: VoiceEndReason
    outcome: VoiceSessionOutcome
    offset_ms: number
}

export type VoiceAgentMessage = VoiceTranscriptMessage | VoiceStateMessage | VoiceEndedMessage

export interface VoiceControlMessage {
    type: 'control'
    action: VoiceControlAction
}

const CONTROL_ACTIONS: ReadonlySet<string> = new Set(['pause', 'resume', 'end'])

export function isVoiceControlMessage(value: unknown): value is VoiceControlMessage {
    if (typeof value !== 'object' || value === null) {
        return false
    }
    const record = value as Record<string, unknown>
    return record['type'] === 'control' && typeof record['action'] === 'string' && CONTROL_ACTIONS.has(record['action'])
}

export function isKnownAgentMessageType(type: unknown): type is VoiceAgentMessage['type'] {
    return type === 'transcript' || type === 'state' || type === 'ended'
}
