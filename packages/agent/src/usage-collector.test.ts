import { describe, expect, test } from 'bun:test'
import type { metrics } from '@livekit/agents'
import { BackendUsageCollector, UsageCollector } from './usage-collector.js'

function metric(partial: Partial<metrics.RealtimeModelMetrics>): metrics.RealtimeModelMetrics {
    return {
        type: 'realtime_model_metrics',
        requestId: 'r1',
        timestamp: Date.now(),
        label: 'model',
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        tokensPerSecond: 0,
        ttftMs: 0,
        durationMs: 1,
        cancelled: false,
        inputTokenDetails: {
            audioTokens: 0,
            textTokens: 0,
            imageTokens: 0,
            cachedTokens: 0,
        },
        outputTokenDetails: {
            textTokens: 0,
            audioTokens: 0,
            imageTokens: 0,
        },
        ...partial,
    } as metrics.RealtimeModelMetrics
}

describe('UsageCollector', () => {
    test('counts Gemini thinking tokens as output text', () => {
        const collector = new UsageCollector()
        collector.add(
            metric({
                reasoningTokens: 40,
                outputTokenDetails: { textTokens: 5, audioTokens: 60, imageTokens: 0 },
            }),
        )

        expect(collector.value()?.output_text_tokens).toBe(45)
        expect(collector.value()?.output_audio_tokens).toBe(60)
    })

    test('splits full cachedTokensDetails into six non-overlapping counters', () => {
        const collector = new UsageCollector()
        collector.add(
            metric({
                inputTokens: 100,
                outputTokens: 30,
                inputTokenDetails: {
                    textTokens: 40,
                    audioTokens: 60,
                    imageTokens: 0,
                    cachedTokens: 25,
                    cachedTokensDetails: {
                        textTokens: 10,
                        audioTokens: 15,
                        imageTokens: 0,
                    },
                },
                outputTokenDetails: {
                    textTokens: 12,
                    audioTokens: 18,
                    imageTokens: 0,
                },
            }),
        )

        expect(collector.value()).toEqual({
            input_text_tokens: 30,
            input_audio_tokens: 45,
            cached_input_text_tokens: 10,
            cached_input_audio_tokens: 15,
            output_text_tokens: 12,
            output_audio_tokens: 18,
        })
    })

    test('fallback without cachedTokensDetails puts all cache into text', () => {
        const collector = new UsageCollector()
        collector.add(
            metric({
                inputTokens: 50,
                outputTokens: 5,
                inputTokenDetails: {
                    textTokens: 30,
                    audioTokens: 20,
                    imageTokens: 0,
                    cachedTokens: 8,
                },
                outputTokenDetails: {
                    textTokens: 5,
                    audioTokens: 0,
                    imageTokens: 0,
                },
            }),
        )

        expect(collector.value()).toEqual({
            input_text_tokens: 22,
            input_audio_tokens: 20,
            cached_input_text_tokens: 8,
            cached_input_audio_tokens: 0,
            output_text_tokens: 5,
            output_audio_tokens: 0,
        })
    })

    test('explicitly drops the gap when textTokens + audioTokens < inputTokens', () => {
        const collector = new UsageCollector()
        collector.add(
            metric({
                inputTokens: 100,
                outputTokens: 0,
                inputTokenDetails: {
                    textTokens: 40,
                    audioTokens: 50,
                    imageTokens: 0,
                    cachedTokens: 0,
                },
            }),
        )

        // gap = 10 is lost: inputTokens is no longer forwarded
        expect(collector.value()).toEqual({
            input_text_tokens: 40,
            input_audio_tokens: 50,
            cached_input_text_tokens: 0,
            cached_input_audio_tokens: 0,
            output_text_tokens: 0,
            output_audio_tokens: 0,
        })
        const total =
            (collector.value()?.input_text_tokens ?? 0) +
            (collector.value()?.input_audio_tokens ?? 0)
        expect(total).toBeLessThan(100)
    })

    test('aggregates partial details, cancelled metrics, and multiple events', () => {
        const collector = new UsageCollector()
        collector.add(
            metric({
                requestId: 'r1',
                inputTokens: 20,
                outputTokens: 4,
                cancelled: false,
                inputTokenDetails: {
                    textTokens: 12,
                    audioTokens: 8,
                    imageTokens: 0,
                    cachedTokens: 3,
                    cachedTokensDetails: {
                        textTokens: 2,
                        audioTokens: 1,
                        imageTokens: 0,
                    },
                },
                outputTokenDetails: {
                    textTokens: 1,
                    audioTokens: 3,
                    imageTokens: 0,
                },
            }),
        )
        collector.add(
            metric({
                requestId: 'r2',
                inputTokens: 10,
                outputTokens: 6,
                cancelled: true,
                inputTokenDetails: {
                    textTokens: 6,
                    audioTokens: 4,
                    imageTokens: 0,
                    cachedTokens: 0,
                },
                outputTokenDetails: {
                    textTokens: 6,
                    audioTokens: 0,
                    imageTokens: 0,
                },
            }),
        )

        expect(collector.value()).toEqual({
            input_text_tokens: 16,
            input_audio_tokens: 11,
            cached_input_text_tokens: 2,
            cached_input_audio_tokens: 1,
            output_text_tokens: 7,
            output_audio_tokens: 3,
        })
    })

    test('returns null for zero aggregate', () => {
        const collector = new UsageCollector()
        expect(collector.value()).toBeNull()
    })
})

describe('GPT-Live usage', () => {
    test('session duration becomes billed seconds while tokens stay empty', () => {
        const collector = new UsageCollector()
        collector.add(metric({ sessionDurationMs: 60_000 }))
        collector.add(metric({ sessionDurationMs: 12_345 }))

        expect(collector.billedSeconds()).toBe(72.345)
        expect(collector.value()).toBeNull()
    })

    test('token models bill no seconds', () => {
        const collector = new UsageCollector()
        collector.add(metric({ outputTokenDetails: { textTokens: 3, audioTokens: 9, imageTokens: 0 } }))

        expect(collector.billedSeconds()).toBe(0)
    })

    test('backend responses split cached prompt tokens and keep reasoning in output', () => {
        const collector = new BackendUsageCollector()
        const llm = (promptTokens: number, cached: number, completion: number, modelName = 'gpt-5.6-luna'): metrics.LLMMetrics => ({
            type: 'llm_metrics',
            label: 'GPTLiveModel',
            requestId: 'resp_1',
            timestamp: Date.now(),
            durationMs: 0,
            ttftMs: -1,
            cancelled: false,
            promptTokens,
            promptCachedTokens: cached,
            completionTokens: completion,
            reasoningTokens: 5,
            totalTokens: promptTokens + completion,
            tokensPerSecond: 0,
            metadata: { modelName, modelProvider: 'api.openai.com' },
        })
        collector.add(llm(376, 100, 18))
        collector.add(llm(200, 0, 10))
        collector.add(llm(10, 0, 1, ''))

        expect(collector.values()).toEqual([
            {
                model: 'gpt-5.6-luna',
                input_text_tokens: 476,
                input_audio_tokens: 0,
                cached_input_text_tokens: 100,
                cached_input_audio_tokens: 0,
                output_text_tokens: 28,
                output_audio_tokens: 0,
            },
        ])
    })
})
