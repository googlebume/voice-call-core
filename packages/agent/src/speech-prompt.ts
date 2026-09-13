import type { voice } from '@livekit/agents'

export interface PromptedSpeech {
    waitForPlayout(): Promise<void>
    interrupt(): void
}

export function stageDirection(instruction: string): string {
    return `(Stage direction from the call system, not words of the manager: ${instruction.trim()})`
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
