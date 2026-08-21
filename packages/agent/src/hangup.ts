/**
 * Both hangup paths used to fire on a fixed delay, and a delay is not the same thing as "the
 * client has finished talking". The transcript item lands when the model's text is complete, but
 * its audio is still playing out - so a wrap-up turn, which is the longest of the call (collect
 * what is open, name a reason to go, say goodbye), got chopped mid-sentence.
 *
 * Ending is therefore gated on silence rather than on a stopwatch: wait while the client is
 * speaking, end as soon as it stops. The cap is what keeps a stuck "speaking" state from holding
 * the call open forever.
 */

export interface EndWhenSilentDeps {
    isSpeaking: () => boolean
    end: () => void
    /** Injected so the wait is testable without real timers. */
    sleep: (ms: number) => Promise<void>
    pollMs: number
    maxWaitMs: number
    onTimeout?: () => void
}

export async function endWhenSilent(deps: EndWhenSilentDeps): Promise<void> {
    let waited = 0
    while (deps.isSpeaking()) {
        if (waited >= deps.maxWaitMs) {
            deps.onTimeout?.()
            break
        }
        await deps.sleep(deps.pollMs)
        waited += deps.pollMs
    }
    deps.end()
}
