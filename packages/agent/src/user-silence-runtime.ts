import type { AgentLocale } from './locale.js'
import type { SessionProfile } from './prompts.js'
import { log } from './logger.js'
import { userSilenceEnd, userSilencePrompt, type UserSilenceWatch } from './user-silence.js'
import type { PromptedSpeech } from './speech-prompt.js'

interface UserSilenceRunnerOptions {
    watch: UserSilenceWatch
    locale: AgentLocale
    profile?: SessionProfile
    sessionId: string
    isBlocked: () => boolean
    promptSpeech: (instruction: string) => PromptedSpeech
    isHangupCommitted: () => boolean
    endCall: () => void
}

export class UserSilenceRunner {
    private readonly options: UserSilenceRunnerOptions
    private inFlight = false
    private handle: PromptedSpeech | null = null
    private cancelled = false

    constructor(options: UserSilenceRunnerOptions) {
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
                log.info('user silence prompt', { session_id: sessionId, attempt: decision.attempt })
                const handle = this.options.promptSpeech(userSilencePrompt(locale, decision.attempt, this.options.profile))
                this.handle = handle
                await handle.waitForPlayout().catch(() => undefined)
                return
            }
            log.info('user silence end', { session_id: sessionId, attempts: watch.attempts })
            const handle = this.options.promptSpeech(userSilenceEnd(locale, this.options.profile))
            this.handle = handle
            await handle.waitForPlayout().catch(() => undefined)
            if (!this.options.isHangupCommitted() && !this.cancelled) {
                this.options.endCall()
            }
        } catch (err: unknown) {
            log.warn('user silence reply generation failed', {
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
            log.warn('user silence prompt could not be interrupted', {
                session_id: this.options.sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        }
        return true
    }
}
