import type { JobContext } from '@livekit/agents'
import type { WorkerConfig } from './config.js'
import type { VoiceEndReason } from './contracts.js'
import { log } from './logger.js'
import { reportEvent } from './session-config.js'

export const SHUTDOWN_REPORT_TIMEOUT_MS = 3_000

interface ShutdownRuntimeOptions {
    ctx: Pick<JobContext, 'addShutdownCallback'>
    config: WorkerConfig
    sessionId: string
    endReason: VoiceEndReason
    disposeGreeting: () => void
    stopResources: () => void
    isEnded: () => boolean
    isDetached: () => boolean
    markEnded: (reason: VoiceEndReason) => void
    publishEnded: (reason: VoiceEndReason) => void
    reportUsage: () => Promise<void>
    waitForEndReport: () => Promise<unknown>
    timeoutMs?: number
}

function withTimeout(work: Promise<unknown>, ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    return Promise.race([
        work.then(() => undefined),
        new Promise<void>((resolve) => {
            timer = setTimeout(resolve, ms)
        }),
    ]).finally(() => {
        clearTimeout(timer)
    })
}

export function registerShutdownRuntime(options: ShutdownRuntimeOptions): void {
    const timeoutMs = options.timeoutMs ?? SHUTDOWN_REPORT_TIMEOUT_MS
    options.ctx.addShutdownCallback(async () => {
        options.disposeGreeting()
        options.stopResources()
        if (options.isDetached()) {
            return
        }
        if (options.isEnded()) {
            await withTimeout(options.waitForEndReport(), timeoutMs)
            return
        }
        options.markEnded(options.endReason)
        options.publishEnded(options.endReason)
        await options.reportUsage()
        try {
            await withTimeout(
                reportEvent(options.config, options.sessionId, {
                    event: 'ended',
                    occurred_at: new Date().toISOString(),
                    end_reason: options.endReason,
                }),
                timeoutMs,
            )
        } catch {
            log.warn('shutdown ended report failed', { session_id: options.sessionId })
        }
    })
}
