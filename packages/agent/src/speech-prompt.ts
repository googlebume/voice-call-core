import type { voice } from '@livekit/agents'
import { log } from './logger.js'
import type { RealtimeModelHandle } from './realtime-model.js'
import {
    GEMINI_OPENING_INSTRUCTION,
    PROMPTED_SPEECH_TIMEOUT_MS,
} from './runtime-constants.js'

export interface PromptedSpeech {
    waitForPlayout(): Promise<void>
    interrupt(): void
}

export function stageDirection(instruction: string): string {
    return `(Stage direction from the call system, not words of the other person: ${instruction.trim()})`
}

export class ServerInitiatedSpeech implements PromptedSpeech {
    private started = false
    private settled = false
    private resolveDone: () => void = () => undefined
    private readonly done: Promise<void>
    private readonly timer: ReturnType<typeof setTimeout>

    constructor(timeoutMs: number) {
        this.done = new Promise<void>((resolve) => {
            this.resolveDone = resolve
        })
        this.timer = setTimeout(() => {
            this.settle()
        }, timeoutMs)
    }

    onAgentState(state: voice.AgentState): void {
        if (state === 'speaking') {
            this.started = true
            return
        }
        if (this.started) {
            this.settle()
        }
    }

    isSettled(): boolean {
        return this.settled
    }

    waitForPlayout(): Promise<void> {
        return this.done
    }

    interrupt(): void {
        this.settle()
    }

    private settle(): void {
        if (this.settled) {
            return
        }
        this.settled = true
        clearTimeout(this.timer)
        this.resolveDone()
    }
}

export interface PromptSpeechController {
    prompt: (
        instructions: string | undefined,
        options?: { allowInterruptions?: boolean; toolChoice?: 'none' },
    ) => PromptedSpeech
    /** A stage direction the model acts on in its own time - GPT-Live only, `null` elsewhere. */
    direct: ((instruction: string) => PromptedSpeech) | null
    onAgentState: (state: voice.AgentState) => void
}

export function createPromptSpeechController(
    session: voice.AgentSession,
    realtime: RealtimeModelHandle,
    sessionId: string,
): PromptSpeechController {
    const serverInitiatedSpeeches = new Set<ServerInitiatedSpeech>()
    const track = (speech: ServerInitiatedSpeech): ServerInitiatedSpeech => {
        serverInitiatedSpeeches.add(speech)
        void speech.waitForPlayout().then(() => {
            serverInitiatedSpeeches.delete(speech)
        })
        return speech
    }
    const sendCommentary = realtime.sendCommentary
    return {
        direct:
            sendCommentary === null
                ? null
                : (instruction: string): PromptedSpeech => {
                      const speech = new ServerInitiatedSpeech(PROMPTED_SPEECH_TIMEOUT_MS)
                      if (!sendCommentary(stageDirection(instruction))) {
                          log.warn('stage direction is not available yet', { session_id: sessionId })
                          speech.interrupt()
                          return speech
                      }
                      return track(speech)
                  },
        prompt: (
            instructions,
            options: { allowInterruptions?: boolean; toolChoice?: 'none' } = {},
        ): PromptedSpeech => {
            if (realtime.canGenerateReply) {
                return session.generateReply({
                    ...(instructions === undefined ? {} : { instructions }),
                    ...options,
                })
            }
            const speech = new ServerInitiatedSpeech(PROMPTED_SPEECH_TIMEOUT_MS)
            if (
                !realtime.sendRealtimeText(
                    stageDirection(instructions ?? GEMINI_OPENING_INSTRUCTION),
                )
            ) {
                log.warn('realtime text prompt is not available yet', { session_id: sessionId })
                speech.interrupt()
                return speech
            }
            return track(speech)
        },
        onAgentState: (state): void => {
            for (const speech of serverInitiatedSpeeches) {
                speech.onAgentState(state)
            }
        },
    }
}
