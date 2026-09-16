import { describe, expect, test } from 'bun:test'
import { firstTokenLatencyFields } from './latency.js'

describe('firstTokenLatencyFields', () => {
    test('рахує затримку від кожної відомої точки', () => {
        expect(
            firstTokenLatencyFields({
                firstResponseChunkAt: 10_000,
                utteranceStartedAt: 2_000,
                utteranceEndedAt: 9_000,
                lastManagerTranscriptAt: 9_400,
            }),
        ).toEqual({
            first_token_from_start_ms: 8_000,
            first_token_ms: 1_000,
            first_token_after_manager_text_ms: 600,
        })
    })

    test('невідомі точки не потрапляють у лог', () => {
        expect(
            firstTokenLatencyFields({
                firstResponseChunkAt: 10_000,
                utteranceStartedAt: null,
                utteranceEndedAt: null,
                lastManagerTranscriptAt: null,
            }),
        ).toEqual({})
    })
})
