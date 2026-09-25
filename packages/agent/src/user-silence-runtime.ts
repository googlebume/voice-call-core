import type { AgentLocale } from './locale.js'
import { log } from './logger.js'
import { managerSilenceEnd, managerSilencePrompt, type ManagerSilenceWatch } from './manager-silence.js'
import type { PromptedSpeech } from './speech-prompt.js'

interface ManagerSilenceRunnerOptions {
    watch: ManagerSilenceWatch
    locale: AgentLocale
    sessionId: string
    isBlocked: () => boolean
    promptSpeech: (instruction: string) => PromptedSpeech
    isHangupCommitted: () => boolean
    endCall: () => void
}

export class ManagerSilenceRunner {
    private readonly options: ManagerSilenceRunnerOptions
    private inFlight = false
    private handle: PromptedSpeech | null = null
    private cancelled = false

    constructor(options: ManagerSilenceRunnerOptions) {
        this.options = options
    }

    get speaking(): boolean {
        return this.inFlight
    }

    async tick(): Promise<void> {
        const { watch, locale, sessionId } = this.options
        const decision = watch.check(this.options.isBlocked())
        if (decision.kind === 'none') {
            return
        }
        this.inFlight = true
        this.cancelled = false
        try {
            if (decision.kind === 'prompt') {
                log.info('manager silence prompt', { session_id: sessionId, attempt: decision.attempt })
                const handle = this.options.promptSpeech(managerSilencePrompt(locale, decision.attempt))
                this.handle = handle
                await handle.waitForPlayout().catch(() => undefined)
                return
            }
            log.info('manager silence end', { session_id: sessionId, attempts: watch.attempts })
            const handle = this.options.promptSpeech(managerSilenceEnd(locale))
            this.handle = handle
            await handle.waitForPlayout().catch(() => undefined)
            if (!this.options.isHangupCommitted() && !this.cancelled) {
                this.options.endCall()
            }
        } catch (err: unknown) {
            log.warn('manager silence reply generation failed', {
                session_id: sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        } finally {
            this.inFlight = false
            this.handle = null
            watch.markDelivered()
        }
    }

    cancel(): boolean {
        if (this.handle === null || this.cancelled) {
            return false
        }
        this.cancelled = true
        try {
            this.handle.interrupt()
        } catch (err: unknown) {
            log.warn('manager silence prompt could not be interrupted', {
                session_id: this.options.sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        }
        return true
    }
}
