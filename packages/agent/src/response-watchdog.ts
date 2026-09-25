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
        if (this.paused) {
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

    check(): ResponseWatchdogDecision {
        if (this.paused || this.waitingSinceMs === null || this.managerSpeaking) {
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
