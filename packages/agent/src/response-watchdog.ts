export type ResponseWatchdogDecision = { kind: 'ok' } | { kind: 'nudge' } | { kind: 'fatal' }

export interface ResponseWatchdogOptions {
    nudgeAfterMs: number
    fatalAfterMs: number
    now: () => number
}

export const DEFAULT_RESPONSE_WATCHDOG: ResponseWatchdogOptions = {
    nudgeAfterMs: 6_000,
    fatalAfterMs: 14_000,
    now: () => Date.now(),
}

export class ResponseWatchdog {
    private readonly options: ResponseWatchdogOptions
    private waitingSinceMs: number | null = null
    private nudged = false
    private managerSpeaking = false
    private agentSpeaking = false
    private paused = false

    constructor(options: ResponseWatchdogOptions) {
        this.options = options
    }

    setPaused(paused: boolean): void {
        this.paused = paused
        this.waitingSinceMs = null
        this.nudged = false
    }

    onManagerTurnEnded(): void {
        // A client already speaking is the reply. A full-duplex model (GPT-Live) starts
        // answering before the manager's transcript is final, so the turn "ends" mid-reply.
        if (this.paused || this.agentSpeaking) {
            return
        }
        this.waitingSinceMs = this.options.now()
        this.nudged = false
    }

    onAgentActivity(): void {
        this.waitingSinceMs = null
        this.nudged = false
    }

    // A manager who takes the floor again before the reply lands is not a silent model: the
    // reply was interrupted, and nothing is owed until they stop. The wait restarts from the
    // moment they go quiet; `nudged` is kept, so a provider that really died still ends the call.
    onManagerSpeaking(speaking: boolean): void {
        this.managerSpeaking = speaking
        if (!speaking && this.waitingSinceMs !== null) {
            this.waitingSinceMs = this.options.now()
        }
    }

    // A reply can outlast fatalAfterMs; only silence after the manager's turn counts. When the
    // client goes quiet, it has answered whatever the manager said before or during its turn.
    onAgentSpeaking(speaking: boolean): void {
        const finishedSpeaking = this.agentSpeaking && !speaking
        this.agentSpeaking = speaking
        if (finishedSpeaking) {
            this.waitingSinceMs = null
            this.nudged = false
        }
    }

    check(): ResponseWatchdogDecision {
        if (this.paused || this.waitingSinceMs === null || this.managerSpeaking || this.agentSpeaking) {
            return { kind: 'ok' }
        }
        const elapsed = this.options.now() - this.waitingSinceMs
        if (elapsed >= this.options.fatalAfterMs) {
            return { kind: 'fatal' }
        }
        if (elapsed >= this.options.nudgeAfterMs && !this.nudged) {
            this.nudged = true
            return { kind: 'nudge' }
        }
        return { kind: 'ok' }
    }
}
