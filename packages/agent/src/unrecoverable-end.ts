import { endWhenSilent } from './hangup.js'
import { log } from './logger.js'

export type UnrecoverableReason = 'error_budget_exhausted' | 'recovery_timeout'

export interface UnrecoverableEndDeps {
    sessionId: string
    isHangupCommitted: () => boolean
    commitHangup: () => void
    isClientSpeaking: () => boolean
    endSession: (reason: 'error') => void
    sleep: (ms: number) => Promise<void>
    pollMs: number
    maxWaitMs: number
}

export interface UnrecoverableEnd {
    readonly handled: boolean
    end: (reason: UnrecoverableReason) => Promise<void>
}

export function createUnrecoverableEnd(deps: UnrecoverableEndDeps): UnrecoverableEnd {
    let handled = false
    return {
        get handled() {
            return handled
        },
        end: async (reason) => {
            if (deps.isHangupCommitted() || handled) {
                return
            }
            handled = true
            deps.commitHangup()
            log.error('realtime session unrecoverable', { session_id: deps.sessionId, reason })
            await endWhenSilent({
                isSpeaking: deps.isClientSpeaking,
                end: () => {
                    deps.endSession('error')
                },
                sleep: deps.sleep,
                pollMs: deps.pollMs,
                maxWaitMs: deps.maxWaitMs,
                onTimeout: () => {
                    log.warn('client still speaking at the unrecoverable-error deadline, ending anyway', {
                        session_id: deps.sessionId,
                    })
                },
            })
        },
    }
}
