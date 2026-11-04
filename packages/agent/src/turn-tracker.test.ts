import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { WorkerConfig } from './config.js'
import type { Publisher } from './publisher.js'
import { TurnTracker } from './turn-tracker.js'

interface ReportedTurn {
    turn_index: number
    speaker: string
    text: string
    offset_ms: number
    is_resume_reaction?: boolean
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

    offsetAtWallMs(wallMs: number): number {
        return wallMs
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
        publisher.offsetMs = 4_200
        tracker.markSpeechEnd('manager')

        publisher.offsetMs = 9_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 12_000
        tracker.onManagerText('друга', true)

        await flush()

        expect(reported.map((turn) => turn.offset_ms)).toEqual([1_000, 9_000])
    })

    test('does not reuse a stale speech-start mark after silence between finalized turns', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 1_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 4_000
        tracker.onManagerText('перша', true)
        publisher.offsetMs = 4_200
        tracker.markSpeechEnd('manager')

        publisher.offsetMs = 9_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 12_000
        tracker.onManagerText('друга', true)

        await flush()

        expect(reported.map((turn) => turn.offset_ms)).toEqual([1_000, 9_000])
    })

    test('keeps the speech-start mark when VAD ends before the next final arrives', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 1_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 4_000
        tracker.onManagerText('перша', true)
        publisher.offsetMs = 4_200
        tracker.markSpeechEnd('manager')

        publisher.offsetMs = 9_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 12_000
        tracker.markSpeechEnd('manager')
        publisher.offsetMs = 12_200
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

    test('a pause in the middle of a reply gives the resumed fragment its own timecode', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 2_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 2_400
        tracker.onManagerText('я хотів би', false)
        tracker.setPaused(true)
        publisher.offsetMs = 3_000
        tracker.onManagerText('я хотів би уточнити', true)
        publisher.offsetMs = 9_000
        tracker.setPaused(false)
        publisher.offsetMs = 9_200
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 9_400
        tracker.onManagerText('уточнити ціну', false)
        publisher.offsetMs = 12_000
        tracker.onManagerText('уточнити ціну', true)

        await flush()

        expect(reported).toHaveLength(1)
        expect(reported[0]?.offset_ms).toBe(9_200)
    })

    test('a pause without an open draft does not break the next timecode', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 1_000
        tracker.markSpeechStart('manager')
        tracker.setPaused(true)
        publisher.offsetMs = 5_000
        tracker.setPaused(false)
        publisher.offsetMs = 6_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 8_000
        tracker.onManagerText('після паузи', true)

        await flush()

        expect(reported[0]?.offset_ms).toBe(6_000)
    })

    test('a repeated pause does not discard the mark taken after the first one', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        tracker.setPaused(true)
        publisher.offsetMs = 4_000
        tracker.markSpeechStart('client')
        tracker.setPaused(true)
        publisher.offsetMs = 7_000
        tracker.onClientText('я слухаю')

        await flush()

        expect(reported[0]?.offset_ms).toBe(4_000)
    })

    test('every fragment of one utterance carries the timecode that utterance began at', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 41_781
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 46_800
        tracker.onManagerText('я хочу, щоб ми зробили попередній крок', true)
        publisher.offsetMs = 50_570
        tracker.onManagerText('і паралельно узгодили принцип', true)

        await flush()

        expect(reported.map((turn) => turn.offset_ms)).toEqual([41_781, 41_781])
    })

    test('every fragment of one agent utterance carries the same timecode', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 464_272
        tracker.markSpeechStart('client')
        publisher.offsetMs = 470_500
        tracker.onClientText('добре, давайте я коротко порівняю')
        publisher.offsetMs = 511_822
        tracker.onClientText('для нашого розміру ваша пропозиція виглядає так')

        await flush()

        expect(reported.map((turn) => turn.offset_ms)).toEqual([464_272, 464_272])
    })

    test('a fragment delivered after VAD closed still belongs to the utterance it was spoken in', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 1_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 4_000
        tracker.onManagerText('перша', true)
        publisher.offsetMs = 4_200
        tracker.markSpeechEnd('manager')
        publisher.offsetMs = 4_600
        tracker.onManagerText('хвіст тієї самої фрази', true)

        await flush()

        expect(reported.map((turn) => turn.offset_ms)).toEqual([1_000, 1_000])
    })

    test('a late final keeps its own utterance start, not the one that began meanwhile', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 794
        tracker.markSpeechStart('client')
        publisher.offsetMs = 1_500
        tracker.onClientText('Алло.')
        publisher.offsetMs = 1_800
        tracker.markSpeechEnd('client')

        publisher.offsetMs = 7_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 9_800
        tracker.markSpeechEnd('manager')
        publisher.offsetMs = 10_443
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 10_600
        tracker.onManagerText('перша частина', true)
        publisher.offsetMs = 13_000
        tracker.onManagerText('друга частина', true)

        await flush()

        expect(reported.map((turn) => turn.offset_ms)).toEqual([794, 7_000, 10_443])
    })

    test('a queued utterance start is not consumed while its own fragments keep arriving', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 2_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 5_000
        tracker.onManagerText('перший фрагмент', true)
        publisher.offsetMs = 7_000
        tracker.onManagerText('другий фрагмент', true)

        await flush()

        expect(reported.map((turn) => turn.offset_ms)).toEqual([2_000, 2_000])
    })

    test('the manager turn after a pause follows the client turn spoken during it', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 2_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 2_500
        tracker.onManagerText('я хотів', false)
        tracker.setPaused(true)
        publisher.offsetMs = 4_000
        tracker.markSpeechStart('client')
        publisher.offsetMs = 5_000
        tracker.onClientText('перепрошую')
        publisher.offsetMs = 9_000
        tracker.setPaused(false)
        publisher.offsetMs = 9_500
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 9_800
        tracker.onManagerText('продовжую', false)
        publisher.offsetMs = 12_000
        tracker.onManagerText('продовжую думку', true)

        await flush()

        expect(reported.map((turn) => turn.speaker)).toEqual(['client', 'manager'])
        expect(reported[0]?.turn_index).toBeLessThan(reported[1]?.turn_index ?? -1)
        expect(reported[1]?.offset_ms).toBe(9_500)
    })

    test('keeps the interrupted client start when the manager barges in before the item is added', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 1_000
        tracker.markSpeechStart('client')
        publisher.offsetMs = 2_500
        tracker.markSpeechStart('manager')
        tracker.markSpeechEnd('client')
        publisher.offsetMs = 4_000
        tracker.onClientText('я хотів сказати більше')
        tracker.onManagerText('зачекайте', true)

        await flush()

        const client = reported.find((turn) => turn.speaker === 'client')
        expect(client?.offset_ms).toBe(1_000)
    })

    test('a replica with no speaking mark at all falls back to its arrival, never to a guess', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 3_400
        tracker.onClientText('так')

        await flush()

        const client = reported.find((turn) => turn.speaker === 'client')
        expect(client?.offset_ms).toBe(3_400)
    })

    test('a later client turn with no audio playback falls back to its arrival, not an unrelated earlier turn\'s mark', async () => {
        // Reproduces a Gemini quirk: a reply's transcript lands via ConversationItemAdded
        // with no AgentStateChanged("speaking") ever firing for it - the audio never played.
        // A manager turn in between rules out "just a trailing fragment of the same reply":
        // reusing the earlier, unrelated client turn's already-consumed start would give two
        // different turns the exact same timecode, which is worse than falling back to "now".
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        publisher.offsetMs = 5_000
        tracker.markSpeechStart('client')
        publisher.offsetMs = 8_000
        tracker.onClientText('перша репліка')
        publisher.offsetMs = 8_200
        tracker.markSpeechEnd('client')

        publisher.offsetMs = 15_000
        tracker.markSpeechStart('manager')
        publisher.offsetMs = 18_000
        tracker.onManagerText('репліка менеджера', true)

        publisher.offsetMs = 20_000
        tracker.onClientText('друга репліка без звуку')

        await flush()

        expect(reported.map((turn) => turn.offset_ms)).toEqual([5_000, 15_000, 20_000])
    })
})

describe('TurnTracker hangup marker', () => {
    test('asks to hang up once per marker, not once per replica', async () => {
        const publisher = new FakePublisher()
        const outcomes: string[] = []
        const tracker = new TurnTracker(
            publisher as unknown as Publisher,
            config,
            'session-1',
            (outcome) => {
                outcomes.push(outcome)
                return 'committed'
            },
        )

        tracker.onClientText('на цьому все, до побачення [END_CALL:refusal]')
        tracker.onClientText('ще раз до побачення [END_CALL:refusal]')

        await flush()

        expect(outcomes).toEqual(['refusal'])
    })

    // The marker is how the client says goodbye, and a goodbye turned down early has to be heard
    // again later - otherwise the first refusal silences every hangup for the rest of the call and
    // the session runs to its hard stop.
    test('hears the next goodbye after one was turned down', async () => {
        const publisher = new FakePublisher()
        const outcomes: string[] = []
        let deferNext = true
        const tracker = new TurnTracker(
            publisher as unknown as Publisher,
            config,
            'session-1',
            (outcome) => {
                outcomes.push(outcome)
                if (deferNext) {
                    deferNext = false
                    return 'deferred'
                }
                return 'committed'
            },
        )

        tracker.onClientText('зараз не на часі, до побачення [END_CALL:refusal]')
        await flush()
        tracker.onClientText('добре, тоді все - до побачення [END_CALL:timeout]')
        await flush()

        expect(outcomes).toEqual(['refusal', 'timeout'])
    })
})

describe('TurnTracker resume continuity', () => {
    test('continues the numbering instead of colliding with the first half of the call', async () => {
        const publisher = new FakePublisher()
        // Транскрипт має унікальний індекс на сесію: почавши з нуля, джоб після повернення
        // мовчки втратив би весь другий відрізок розмови.
        const tracker = new TurnTracker(
            publisher as unknown as Publisher,
            config,
            'session-1',
            () => 'committed',
            7,
        )

        tracker.markSpeechStart('manager')
        tracker.onManagerText('я повернувся', true)
        await flush()

        expect(reported[0]?.turn_index).toBe(7)
    })

    test('marks only the first agent reply after a return', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)

        tracker.markNextAgentTurnAsResumeReaction()
        tracker.markSpeechStart('client')
        tracker.onClientText('ви ще там?')
        tracker.markSpeechStart('client')
        tracker.onClientText('то що вирішуємо?')
        await flush()

        expect(reported[0]?.is_resume_reaction).toBe(true)
        expect(reported[1]?.is_resume_reaction).toBe(false)
    })
})

describe('TurnTracker report delivery', () => {
    function failingFetch(statuses: Array<number | 'network'>): { attempts: number[] } {
        const seen = { attempts: [] as number[] }
        let call = 0
        globalThis.fetch = (async (_url: string, init?: { body?: string }) => {
            const payload = JSON.parse(init?.body ?? '{}') as { event: string; turn?: ReportedTurn }
            seen.attempts.push(payload.turn?.turn_index ?? -1)
            const next = statuses[Math.min(call, statuses.length - 1)]
            call += 1
            if (next === 'network' || next === undefined) {
                throw new TypeError('fetch failed')
            }
            if (next < 300 && payload.turn !== undefined) {
                reported.push(payload.turn)
            }
            return new Response('{}', { status: next })
        }) as unknown as typeof fetch
        return seen
    }

    function retryingTracker(publisher: FakePublisher, sleep: (ms: number) => Promise<void>): TurnTracker {
        return new TurnTracker(publisher as unknown as Publisher, config, 'session-1', () => 'committed', 0, {
            backoffMs: [500, 1_000, 2_000, 4_000, 8_000],
            sleep,
        })
    }

    test('retries a turn the orchestrator could not take and keeps its index and timecode', async () => {
        const seen = failingFetch([503, 'network', 204])
        const slept: number[] = []
        const publisher = new FakePublisher()
        const tracker = retryingTracker(publisher, async (ms) => {
            slept.push(ms)
        })

        publisher.offsetMs = 2_000
        tracker.onClientText('Добрий день')
        await tracker.waitForReports(1_000)

        expect(seen.attempts).toEqual([0, 0, 0])
        expect(slept).toEqual([500, 1_000])
        expect(reported).toEqual([
            { turn_index: 0, speaker: 'client', text: 'Добрий день', offset_ms: 2_000, is_resume_reaction: false },
        ])
    })

    test('does not retry a rejected turn', async () => {
        const seen = failingFetch([400])
        const tracker = retryingTracker(new FakePublisher(), async () => undefined)

        tracker.onClientText('Добрий день')
        await tracker.waitForReports(1_000)

        expect(seen.attempts).toEqual([0])
    })

    test('gives up after five retries', async () => {
        const seen = failingFetch(['network'])
        const tracker = retryingTracker(new FakePublisher(), async () => undefined)

        tracker.onClientText('Добрий день')
        await tracker.waitForReports(1_000)

        expect(seen.attempts).toHaveLength(6)
    })

    test('a healthy turn is sent once and leaves nothing in flight', async () => {
        const tracker = retryingTracker(new FakePublisher(), async () => undefined)

        tracker.onClientText('Добрий день')
        await tracker.waitForReports(1_000)

        expect(reported).toHaveLength(1)
        const started = Date.now()
        await tracker.waitForReports(5_000)
        expect(Date.now() - started).toBeLessThan(50)
    })

    test('waiting for reports is capped', async () => {
        failingFetch([503])
        const tracker = retryingTracker(
            new FakePublisher(),
            () =>
                new Promise((resolve) => {
                    setTimeout(resolve, 1_000)
                }),
        )

        tracker.onClientText('Добрий день')
        const started = Date.now()
        await tracker.waitForReports(30)

        expect(Date.now() - started).toBeLessThan(500)
    })
})

describe('TurnTracker with a GPT-Live transcript', () => {
    test('reports whole turns in speaking order with timeline timecodes', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)
        let now = 0
        tracker.enableDuplexTranscript(() => now)
        tracker.onDuplexSessionStarted()

        // The reply is heard at 7.3s, before the manager's 6.0-7.0s turn is transcribed; the
        // model timeline happens to match the wall clock here.
        now = 7_300
        tracker.markSpeechStart('client')
        now = 7_400
        tracker.onDuplexDelta('client', { text: 'Слухаю вас,', startMs: 7_300, endMs: 7_700 })
        now = 7_900
        tracker.onDuplexDelta('manager', { text: 'Алло', startMs: 6_000, endMs: 6_500 })
        now = 8_400
        tracker.onDuplexDelta('manager', { text: ', так-так, чую', startMs: 6_600, endMs: 7_000 })
        tracker.onManagerText('Алло, так-так, чую', true)
        tracker.onDuplexDelta('client', { text: ' хто це?', startMs: 7_800, endMs: 8_300 })
        tracker.onClientText('Слухаю вас, хто це?')
        now = 20_000
        await tracker.waitForReports(1_000)

        expect(reported.map((turn) => [turn.turn_index, turn.speaker, turn.text, turn.offset_ms])).toEqual([
            [0, 'manager', 'Алло, так-так, чую', 6_000],
            [1, 'client', 'Слухаю вас, хто це?', 7_300],
        ])
        expect(tracker.lastManagerText()).toBe('Алло, так-так, чую')
    })

    test('a paused call takes no manager text into the transcript', async () => {
        const publisher = new FakePublisher()
        const tracker = trackerWith(publisher)
        let now = 0
        tracker.enableDuplexTranscript(() => now)
        tracker.onDuplexSessionStarted()
        tracker.setPaused(true)
        now = 1_000
        tracker.onDuplexDelta('manager', { text: 'це не для запису', startMs: 500, endMs: 900 })
        tracker.setPaused(false)
        now = 20_000
        await tracker.waitForReports(1_000)

        expect(reported).toEqual([])
    })
})
