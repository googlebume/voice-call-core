import type { JobContext } from '@livekit/agents'
import type { WorkerConfig } from './config.js'
import type { VoiceEndReason } from './contracts.js'
import { log } from './logger.js'
import { reportEvent } from './session-config.js'

interface ShutdownRuntimeOptions {
    ctx: JobContext
    config: WorkerConfig
    sessionId: string
    disposeGreeting: () => void
    stopResources: () => void
    isEnded: () => boolean
    isDetached: () => boolean
    markEnded: (reason: VoiceEndReason) => void
    publishEnded: (reason: VoiceEndReason) => void
    reportUsage: () => Promise<void>
}

export function registerShutdownRuntime(options: ShutdownRuntimeOptions): void {
    options.ctx.addShutdownCallback(async () => {
        options.disposeGreeting()
        options.stopResources()
        if (options.isEnded() || options.isDetached()) {
            return
        }
        options.markEnded('agent_hangup')
        options.publishEnded('agent_hangup')
        await options.reportUsage()
        try {
            await Promise.race([
                reportEvent(options.config, options.sessionId, {
                    event: 'ended',
                    occurred_at: new Date().toISOString(),
                    end_reason: 'agent_hangup',
                }),
                new Promise<void>((resolve) => {
                    setTimeout(resolve, 3_000)
                }),
            ])
        } catch {
            log.warn('shutdown ended report failed', { session_id: options.sessionId })
        }
    })
}
