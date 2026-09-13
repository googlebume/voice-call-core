export type RealtimeErrorDecision =
    | { kind: 'recovering'; attempt: number }
    | { kind: 'fatal'; reason: 'error_budget_exhausted' | 'recovery_timeout' }

export interface RealtimeHealthOptions {
    maxErrors: number
    windowMs: number
    recoveryTimeoutMs: number
    now: () => number
}

export const DEFAULT_REALTIME_HEALTH: RealtimeHealthOptions = {
    maxErrors: 3,
    windowMs: 120_000,
    recoveryTimeoutMs: 15_000,
    now: () => Date.now(),
}

export class RealtimeHealth {
    private readonly options: RealtimeHealthOptions
    private errorTimestamps: number[] = []
    private recoveringSinceMs: number | null = null

    constructor(options: RealtimeHealthOptions) {
        this.options = options
    }

    onError(): RealtimeErrorDecision {
        const now = this.options.now()
        this.errorTimestamps = this.errorTimestamps.filter(
            (timestamp) => now - timestamp <= this.options.windowMs,
        )
        this.errorTimestamps.push(now)
        if (this.errorTimestamps.length > this.options.maxErrors) {
            return { kind: 'fatal', reason: 'error_budget_exhausted' }
        }
        if (this.recoveringSinceMs === null) {
            this.recoveringSinceMs = now
        }
        return { kind: 'recovering', attempt: this.errorTimestamps.length }
    }

    onHealthy(): void {
        this.errorTimestamps = []
        this.recoveringSinceMs = null
    }

    isRecovering(): boolean {
        return this.recoveringSinceMs !== null
    }

    checkRecovery(): RealtimeErrorDecision | null {
        if (this.recoveringSinceMs === null) {
            return null
        }
        const now = this.options.now()
        if (now - this.recoveringSinceMs > this.options.recoveryTimeoutMs) {
            return { kind: 'fatal', reason: 'recovery_timeout' }
        }
        return null
    }
}
