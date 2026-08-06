export type PacingPhase = 'discovery' | 'pressure' | 'decision' | 'wrapup'

export function phaseAt(
    elapsedMs: number,
    softMinSeconds: number,
    softMaxSeconds: number,
): PacingPhase {
    const elapsedSeconds = elapsedMs / 1000
    if (elapsedSeconds < 90) {
        return 'discovery'
    }
    if (elapsedSeconds < softMinSeconds) {
        return 'pressure'
    }
    if (elapsedSeconds < softMaxSeconds) {
        return 'decision'
    }
    return 'wrapup'
}

export class PacingTracker {
    private lastReportedPhase: PacingPhase | null = null
    private readonly softMinSeconds: number
    private readonly softMaxSeconds: number

    constructor(softMinSeconds: number, softMaxSeconds: number) {
        this.softMinSeconds = softMinSeconds
        this.softMaxSeconds = softMaxSeconds
    }

    check(elapsedMs: number): { phase: PacingPhase; changed: boolean } {
        const phase = phaseAt(elapsedMs, this.softMinSeconds, this.softMaxSeconds)
        if (this.lastReportedPhase === null) {
            this.lastReportedPhase = phase
            return { phase, changed: false }
        }
        const changed = phase !== this.lastReportedPhase
        if (changed) {
            this.lastReportedPhase = phase
        }
        return { phase, changed }
    }
}
