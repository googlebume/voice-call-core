export class CallClock {
    private readonly startedAtMs: number
    private readonly now: () => number
    private pausedTotalMs = 0
    private pausedAtMs: number | null = null

    constructor(startedAtMs: number, now: () => number) {
        this.startedAtMs = startedAtMs
        this.now = now
    }

    pause(): void {
        if (this.pausedAtMs === null) {
            this.pausedAtMs = this.now()
        }
    }

    resume(): void {
        if (this.pausedAtMs === null) {
            return
        }
        this.pausedTotalMs += Math.max(0, this.now() - this.pausedAtMs)
        this.pausedAtMs = null
    }

    isPaused(): boolean {
        return this.pausedAtMs !== null
    }

    elapsedSeconds(): number {
        const endMs = this.pausedAtMs ?? this.now()
        return Math.max(0, endMs - this.startedAtMs - this.pausedTotalMs) / 1000
    }
}
