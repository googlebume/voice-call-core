import { log } from './logger.js'

export interface CallStartOptions {
    sessionId: string
    start: () => Promise<void>
    endWithError: () => void
    stopResources: () => void
}

export async function startCallOrEnd(options: CallStartOptions): Promise<boolean> {
    try {
        await options.start()
        return true
    } catch (err: unknown) {
        options.endWithError()
        options.stopResources()
        log.error('call start failed, ending the session', {
            session_id: options.sessionId,
            error: err instanceof Error ? err.message : String(err),
        })
        return false
    }
}
