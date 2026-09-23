import type { JobContext } from '@livekit/agents'
import type { WorkerConfig } from './config.js'
import type { VoiceEndReason } from './contracts.js'
import type { JobMetadata } from './job-runtime.js'
import { log } from './logger.js'
import { Publisher } from './publisher.js'
import {
    fetchSessionConfig,
    reportEvent,
    type AgentSessionConfig,
    voiceOrchHost,
} from './session-config.js'

interface SessionBootstrapOptions {
    ctx: JobContext
    config: WorkerConfig
    metadata: JobMetadata
    sessionId: string
    roomName: string
    markEnded: (reason: VoiceEndReason) => void
}

export async function loadSessionConfigOrStop(
    options: SessionBootstrapOptions,
): Promise<AgentSessionConfig | null> {
    let sessionConfig: AgentSessionConfig
    try {
        sessionConfig = await fetchSessionConfig(options.config, options.sessionId)
    } catch (err) {
        log.error('failed to fetch agent-config', {
            session_id: options.sessionId,
            room: options.roomName,
            voice_orch: voiceOrchHost(options.config.voiceOrchUrl),
            error: err instanceof Error ? err.message : String(err),
        })
        const publisher = new Publisher(options.ctx.room, Date.now(), options.sessionId)
        await options.ctx.connect()
        publisher.ended('error')
        options.markEnded('error')
        void reportEvent(options.config, options.sessionId, {
            event: 'ended',
            occurred_at: new Date().toISOString(),
            end_reason: 'error',
        })
        options.ctx.shutdown('agent_config_error')
        return null
    }

    if (options.metadata.model && options.metadata.model !== sessionConfig.realtimeModel) {
        log.info('job metadata model differs from agent-config, using agent-config', {
            session_id: options.sessionId,
            metadata_model: options.metadata.model,
            config_model: sessionConfig.realtimeModel,
        })
    }

    if (sessionConfig.isResume && sessionConfig.remainingSeconds <= 0) {
        log.info('resumed session is already out of time', { session_id: options.sessionId })
        const publisher = new Publisher(options.ctx.room, Date.now(), options.sessionId)
        await options.ctx.connect()
        publisher.ended('timeout', 'timeout')
        options.markEnded('timeout')
        await reportEvent(options.config, options.sessionId, {
            event: 'ended',
            occurred_at: new Date().toISOString(),
            end_reason: 'timeout',
            outcome: 'timeout',
        }).catch((err: unknown) => {
            log.warn('timeout report failed', {
                session_id: options.sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        })
        options.ctx.shutdown('timeout')
        return null
    }

    return sessionConfig
}
