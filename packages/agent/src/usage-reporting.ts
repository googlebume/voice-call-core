import { voice } from '@livekit/agents'
import type { WorkerConfig } from './config.js'
import type { RealtimeModelHandle } from './realtime-model.js'
import { reportEvent } from './session-config.js'
import { BackendUsageCollector, UsageCollector } from './usage-collector.js'

export function createUsageReporter(
    session: voice.AgentSession,
    realtime: RealtimeModelHandle,
    config: WorkerConfig,
    sessionId: string,
): () => Promise<void> {
    const usageCollector = new UsageCollector()
    const backendCollector = new BackendUsageCollector()
    let reported = false
    session.on(voice.AgentSessionEventTypes.MetricsCollected, (event) => {
        if (event.metrics.type === 'realtime_model_metrics') usageCollector.add(event.metrics)
        // LLM metrics belong to the backend Responses model of GPT-Live, or to the text model of a
        // cascaded custom provider.
        if (event.metrics.type === 'llm_metrics') backendCollector.add(event.metrics)
    })

    return async (): Promise<void> => {
        if (reported) {
            return
        }
        reported = true
        const usage = usageCollector.value()
        const billedSeconds = usageCollector.billedSeconds()
        if (usage !== null || billedSeconds > 0) {
            await reportEvent(config, sessionId, {
                event: 'usage',
                occurred_at: new Date().toISOString(),
                usage: {
                    role: 'voice',
                    provider: realtime.provider,
                    model: realtime.model,
                    ...(billedSeconds > 0 ? { billed_seconds: billedSeconds } : {}),
                    input_text_tokens: usage?.input_text_tokens ?? 0,
                    input_audio_tokens: usage?.input_audio_tokens ?? 0,
                    cached_input_text_tokens: usage?.cached_input_text_tokens ?? 0,
                    cached_input_audio_tokens: usage?.cached_input_audio_tokens ?? 0,
                    output_text_tokens: usage?.output_text_tokens ?? 0,
                    output_audio_tokens: usage?.output_audio_tokens ?? 0,
                },
            })
        }
        for (const { model, ...tokens } of backendCollector.values()) {
            await reportEvent(config, sessionId, {
                event: 'usage',
                occurred_at: new Date().toISOString(),
                usage: { role: 'voice_backend', provider: realtime.provider, model, ...tokens },
            })
        }
    }
}
