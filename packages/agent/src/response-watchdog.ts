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

    constructor(options: ResponseWatchdogOptions) {
        this.options = options
    }

    onManagerTurnEnded(): void {
        this.waitingSinceMs = this.options.now()
        this.nudged = false
    }

    onAgentActivity(): void {
        this.waitingSinceMs = null
        this.nudged = false
    }

    check(): ResponseWatchdogDecision {
        if (this.waitingSinceMs === null) {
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
