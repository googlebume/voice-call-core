import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { WorkerConfig } from './config.js'
import type { Publisher } from './publisher.js'
import { TurnTracker } from './turn-tracker.js'

interface ReportedTurn {
    turn_index: number
    speaker: string
    text: string
    offset_ms: number
}

const config = {
    voiceOrchUrl: 'http://voice-orch.test',
    internalToken: 'test-token',
} as WorkerConfig

class FakePublisher {
    offsetMs = 0

    currentOffsetMs(): number {
        return this.offsetMs
    }

    transcript(): void {
        // The transcript stream is not what the timecodes are read from.
    }
}

function trackerWith(publisher: FakePublisher): TurnTracker {
    return new TurnTracker(publisher as unknown as Publisher, config, 'session-1')
}

const originalFetch = globalThis.fetch
let reported: ReportedTurn[] = []

beforeEach(() => {
    reported = []
    globalThis.fetch = (async (_url: string, init?: { body?: string }) => {
        const payload = JSON.parse(init?.body ?? '{}') as { event: string; turn?: ReportedTurn }
        if (payload.event === 'turn' && payload.turn !== undefined) {
            reported.push(payload.turn)
        }
        return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
})

afterEach(() => {
    globalThis.fetch = originalFetch
})

async function flush(): Promise<void> {
    await new Promise((resolve) => {
        setTimeout(resolve, 0)
    })
}

describe('TurnTracker timecodes', () => {
    test('reports the manager turn at the start of the speech, not at the final transcript', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 1_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 1_400
        tracker.onManagerText('добрий', false)
        publisher.offsetMs = 5_000
        tracker.onManagerText('добрий день', true)

        await flush()

        expect(reported).toHaveLength(1)
        expect(reported[0]?.offset_ms).toBe(1_000)
    })

    test('keeps the opening timecode when the reply is split into several segments', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 2_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 2_500
        tracker.onManagerText('я хотів', false)
        publisher.offsetMs = 3_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 6_000
        tracker.onManagerText('я хотів запитати', true)

        await flush()

        expect(reported[0]?.offset_ms).toBe(2_000)
    })

    test('starts a fresh timecode for the next turn of the same speaker', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 1_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 4_000
        tracker.onManagerText('перша', true)

        publisher.offsetMs = 9_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 12_000
        tracker.onManagerText('друга', true)

        await flush()

        expect(reported.map((turn) => turn.offset_ms)).toEqual([1_000, 9_000])
    })

    test('uses the agent speech start for the client turn', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 7_000
        tracker.markSpeechStart('client')
        publisher.offsetMs = 11_000
        tracker.onClientText('слухаю вас')

        await flush()

        expect(reported[0]?.speaker).toBe('client')
        expect(reported[0]?.offset_ms).toBe(7_000)
    })

    test('falls back to the first transcript chunk when no speech start was seen', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 2_000
        tracker.onManagerText('без vad', false)
        publisher.offsetMs = 8_000
        tracker.onManagerText('без vad повністю', true)

        await flush()

        expect(reported[0]?.offset_ms).toBe(2_000)
    })
})
