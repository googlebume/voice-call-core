import type { Room } from '@livekit/rtc-node'
import {
    VOICE_TOPIC_STATE,
    VOICE_TOPIC_TRANSCRIPT,
    type VoiceAgentActivity,
    type VoiceEndReason,
    type VoiceEndedMessage,
    type VoiceSessionOutcome,
    type VoiceStateMessage,
    type VoiceTranscriptMessage,
    type VoiceUserActivity,
} from './contracts.js'
import { log } from './logger.js'

const encoder = new TextEncoder()

export class Publisher {
    private readonly room: Room
    private startedAtMs: number
    /**
     * Скільки розмова вже тривала до цього під'єднання. Джоб після повернення співрозмовника
     * стартує з нуля, і без цієї бази таймкоди другого відрізка наклалися б на перший.
     */
    private readonly offsetBaseMs: number
    private readonly sessionId: string
    private stateSnapshot: Omit<VoiceStateMessage, 'type' | 'offset_ms'> = {
        agent: 'connecting',
        user: 'silent',
        paused: false,
    }

    constructor(room: Room, startedAtMs: number, sessionId: string, offsetBaseMs = 0) {
        this.room = room
        this.startedAtMs = startedAtMs
        this.offsetBaseMs = Math.max(0, offsetBaseMs)
        this.sessionId = sessionId
    }

    /**
     * Re-anchors the transcript clock to the moment audio starts flowing. The
     * publisher is built before `session.start()` and `ctx.connect()`, and those
     * two take a second or two - counted from there, every timecode lands that far
     * past the start of its reply in the recording.
     */
    markMediaStart(): void {
        this.startedAtMs = Date.now()
    }

    private offsetMs(): number {
        return this.offsetBaseMs + Math.max(0, Date.now() - this.startedAtMs)
    }

    private async publish(topic: string, payload: unknown, reliable: boolean): Promise<void> {
        const participant = this.room.localParticipant
        if (!participant) {
            log.warn('publish skipped: no localParticipant', {
                session_id: this.sessionId,
                topic,
            })
            return
        }
        try {
            const bytes = encoder.encode(JSON.stringify(payload))
            await participant.publishData(bytes, { topic, reliable })
        } catch (err) {
            log.warn('publishData failed', {
                session_id: this.sessionId,
                topic,
                error: err instanceof Error ? err.message : String(err),
            })
        }
    }

    transcript(msg: Omit<VoiceTranscriptMessage, 'type' | 'offset_ms'>): void {
        const full: VoiceTranscriptMessage = {
            type: 'transcript',
            ...msg,
            offset_ms: this.offsetMs(),
        }
        void this.publish(VOICE_TOPIC_TRANSCRIPT, full, true)
    }

    state(patch: Partial<Omit<VoiceStateMessage, 'type' | 'offset_ms'>>): void {
        this.stateSnapshot = {
            agent: patch.agent ?? this.stateSnapshot.agent,
            user: patch.user ?? this.stateSnapshot.user,
            paused: patch.paused ?? this.stateSnapshot.paused,
        }
        const full: VoiceStateMessage = {
            type: 'state',
            agent: this.stateSnapshot.agent,
            user: this.stateSnapshot.user,
            paused: this.stateSnapshot.paused,
            offset_ms: this.offsetMs(),
        }
        // Speaking transitions are sparse and drive the live UI.  Sending them as
        // unreliable packets drops short VAD edges under ordinary WebRTC jitter,
        // leaving the browser stuck on "silent" (or "thinking") until the next
        // unrelated event.  There is no throughput benefit worth that loss here.
        void this.publish(VOICE_TOPIC_STATE, full, true)
    }

    ended(reason: VoiceEndReason, outcome: VoiceSessionOutcome = ''): void {
        const full: VoiceEndedMessage = {
            type: 'ended',
            end_reason: reason,
            outcome,
            offset_ms: this.offsetMs(),
        }
        void this.publish(VOICE_TOPIC_STATE, full, true)
    }

    currentOffsetMs(): number {
        return this.offsetMs()
    }

    /** Recording timecode of an earlier wall-clock moment. */
    offsetAtWallMs(wallMs: number): number {
        return this.offsetBaseMs + Math.max(0, wallMs - this.startedAtMs)
    }

    currentAgent(): VoiceAgentActivity {
        return this.stateSnapshot.agent
    }

    currentUser(): VoiceUserActivity {
        return this.stateSnapshot.user
    }

    isPaused(): boolean {
        return this.stateSnapshot.paused
    }
}
