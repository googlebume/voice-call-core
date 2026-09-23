import { voice } from '@livekit/agents'
import type { WorkerConfig } from './config.js'
import type { RealtimeModelHandle } from './realtime-model.js'
import { reportEvent } from './session-config.js'
import { UsageCollector } from './usage-collector.js'

export function createUsageReporter(
    session: voice.AgentSession,
    realtime: RealtimeModelHandle,
    config: WorkerConfig,
    sessionId: string,
): () => Promise<void> {
    const usageCollector = new UsageCollector()
    let reported = false
    session.on(voice.AgentSessionEventTypes.MetricsCollected, (event) => {
        if (event.metrics.type === 'realtime_model_metrics') usageCollector.add(event.metrics)
    })

    return async (): Promise<void> => {
        if (reported) {
            return
        }
        reported = true
        const usage = usageCollector.value()
        if (usage === null) {
            return
        }
        await reportEvent(config, sessionId, {
            event: 'usage',
            occurred_at: new Date().toISOString(),
            usage: {
                role: 'voice',
                provider: realtime.provider,
                model: realtime.model,
                ...usage,
            },
        })
    }
}
