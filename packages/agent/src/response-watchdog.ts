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
    private userSpeaking = false
    private agentSpeaking = false
    private paused = false
    // Words the user said since the agent last answered. Gemini finalizes the user's
    // transcript only when its own reply completes, so a reply that never comes never sends the
    // final transcript either; these interim words are what arms the wait in that case.
    private userWordsPending = false

    constructor(options: ResponseWatchdogOptions) {
        this.options = options
    }

    setPaused(paused: boolean): void {
        this.paused = paused
        this.waitingSinceMs = null
        this.nudged = false
        this.userWordsPending = false
    }

    onUserTurnEnded(): void {
        // An agent already speaking is the reply. A full-duplex model (GPT-Live) starts
        // answering before the user's transcript is final, so the turn "ends" mid-reply.
        this.userWordsPending = false
        if (this.paused || this.agentSpeaking) {
            return
        }
        this.waitingSinceMs = this.options.now()
        this.nudged = false
    }

    // An interim (not final) transcript of the user with actual words in it. Arms the wait
    // once the user is quiet: right away if they already stopped, otherwise when they do.
    onUserWords(): void {
        if (this.paused) {
            return
        }
        this.userWordsPending = true
        this.armAfterUserWords()
    }

    onAgentActivity(): void {
        this.waitingSinceMs = null
        this.nudged = false
        this.userWordsPending = false
    }

    // A user who takes the floor again before the reply lands is not a silent model: the
    // reply was interrupted, and nothing is owed until they stop. The wait restarts from the
    // moment they go quiet; `nudged` is kept, so a provider that really died still ends the call.
    onUserSpeaking(speaking: boolean): void {
        this.userSpeaking = speaking
        if (!speaking && this.waitingSinceMs !== null) {
            this.waitingSinceMs = this.options.now()
        }
        if (!speaking) {
            this.armAfterUserWords()
        }
    }

    // A VAD blip or noise without words owes no reply, so only a turn with words arms the wait.
    private armAfterUserWords(): void {
        if (
            !this.userWordsPending ||
            this.paused ||
            this.userSpeaking ||
            this.agentSpeaking ||
            this.waitingSinceMs !== null
        ) {
            return
        }
        this.waitingSinceMs = this.options.now()
        this.nudged = false
    }

    // A reply can outlast fatalAfterMs; only silence after the user's turn counts. When the
    // agent goes quiet, it has answered whatever the user said before or during its turn.
    onAgentSpeaking(speaking: boolean): void {
        const finishedSpeaking = this.agentSpeaking && !speaking
        this.agentSpeaking = speaking
        if (finishedSpeaking) {
            this.waitingSinceMs = null
            this.nudged = false
            this.userWordsPending = false
        }
    }

    check(): ResponseWatchdogDecision {
        if (this.paused || this.waitingSinceMs === null || this.userSpeaking || this.agentSpeaking) {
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
