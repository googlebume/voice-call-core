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
    // Words the manager said since the client last answered. Gemini finalizes the manager's
    // transcript only when its own reply completes, so a reply that never comes never sends the
    // final transcript either; these interim words are what arms the wait in that case.
    private managerWordsPending = false

    constructor(options: ResponseWatchdogOptions) {
        this.options = options
    }

    setPaused(paused: boolean): void {
        this.paused = paused
        this.waitingSinceMs = null
        this.nudged = false
        this.managerWordsPending = false
    }

    onManagerTurnEnded(): void {
        // A client already speaking is the reply. A full-duplex model (GPT-Live) starts
        // answering before the manager's transcript is final, so the turn "ends" mid-reply.
        this.managerWordsPending = false
        if (this.paused || this.agentSpeaking) {
            return
        }
        this.waitingSinceMs = this.options.now()
        this.nudged = false
    }

    // An interim (not final) transcript of the manager with actual words in it. Arms the wait
    // once the manager is quiet: right away if they already stopped, otherwise when they do.
    onManagerWords(): void {
        if (this.paused) {
            return
        }
        this.managerWordsPending = true
        this.armAfterManagerWords()
    }

    onAgentActivity(): void {
        this.waitingSinceMs = null
        this.nudged = false
        this.managerWordsPending = false
    }

    // A manager who takes the floor again before the reply lands is not a silent model: the
    // reply was interrupted, and nothing is owed until they stop. The wait restarts from the
    // moment they go quiet; `nudged` is kept, so a provider that really died still ends the call.
    onManagerSpeaking(speaking: boolean): void {
        this.managerSpeaking = speaking
        if (!speaking && this.waitingSinceMs !== null) {
            this.waitingSinceMs = this.options.now()
        }
        if (!speaking) {
            this.armAfterManagerWords()
        }
    }

    // A VAD blip or noise without words owes no reply, so only a turn with words arms the wait.
    private armAfterManagerWords(): void {
        if (
            !this.managerWordsPending ||
            this.paused ||
            this.managerSpeaking ||
            this.agentSpeaking ||
            this.waitingSinceMs !== null
        ) {
            return
        }
        this.waitingSinceMs = this.options.now()
        this.nudged = false
    }

    // A reply can outlast fatalAfterMs; only silence after the manager's turn counts. When the
    // client goes quiet, it has answered whatever the manager said before or during its turn.
    onAgentSpeaking(speaking: boolean): void {
        const finishedSpeaking = this.agentSpeaking && !speaking
        this.agentSpeaking = speaking
        if (finishedSpeaking) {
            this.waitingSinceMs = null
            this.nudged = false
            this.managerWordsPending = false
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
