import { describe, expect, test } from 'bun:test'
import { DEFAULT_DUPLEX_TRANSCRIPT, DuplexTranscript, type DuplexTurnUpdate } from './duplex-transcript.js'

interface Harness {
    transcript: DuplexTranscript
    published: DuplexTurnUpdate[]
    reported: DuplexTurnUpdate[]
    at: (wallMs: number) => void
    live: () => Map<number, DuplexTurnUpdate>
}

// Until a reply calibrates it, a turn's start comes from the tightest arrival bound; the tests that
// check positions calibrate first or keep the arrival right at the end of the speech.
function setup(): Harness {
    let now = 0
    let nextIndex = 0
    const published: DuplexTurnUpdate[] = []
    const reported: DuplexTurnUpdate[] = []
    const transcript = new DuplexTranscript({
        ...DEFAULT_DUPLEX_TRANSCRIPT,
        now: () => now,
        allocateIndex: () => nextIndex++,
        publish: (turn) => published.push(turn),
        report: (turn) => reported.push(turn),
    })
    return {
        transcript,
        published,
        reported,
        at: (wallMs) => {
            now = wallMs
        },
        // What the call screen shows: the latest update per turn number.
        live: () => new Map(published.map((turn) => [turn.index, turn])),
    }
}

describe('DuplexTranscript', () => {
    test('a manager utterance transcribed in late, uneven fragments stays one turn', () => {
        const { transcript, reported, at } = setup()
        transcript.onSessionStarted()
        at(11_200)
        transcript.onDelta('manager', { text: 'Привіт', startMs: 10_000, endMs: 10_400 })
        at(13_400)
        transcript.onDelta('manager', { text: '. Дивись', startMs: 10_600, endMs: 11_000 })
        at(14_300)
        transcript.onDelta('manager', { text: '. Це GPT Live', startMs: 11_100, endMs: 11_600 })
        at(20_000)
        transcript.tick()

        expect(reported.map((turn) => turn.text)).toEqual(['Привіт. Дивись. Це GPT Live'])
    })

    test('a real pause starts a new turn of the same speaker', () => {
        const { transcript, reported, at } = setup()
        transcript.onSessionStarted()
        at(5_500)
        transcript.onDelta('manager', { text: 'Ну і тоді', startMs: 5_000, endMs: 5_400 })
        at(9_500)
        transcript.onDelta('manager', { text: 'дура ти', startMs: 9_000, endMs: 9_400 })
        at(20_000)
        transcript.tick()

        expect(reported.map((turn) => turn.text)).toEqual(['Ну і тоді', 'дура ти'])
    })

    test('text shows up live the moment it arrives', () => {
        const { transcript, published, at } = setup()
        transcript.onSessionStarted()
        at(1_300)
        transcript.onDelta('client', { text: 'Слухаю', startMs: 1_000, endMs: 1_300 })
        at(1_600)
        transcript.onDelta('client', { text: ' вас', startMs: 1_300, endMs: 1_600 })

        expect(published.map((turn) => [turn.text, turn.final])).toEqual([
            ['Слухаю', false],
            ['Слухаю вас', false],
        ])
    })

    test('a manager turn transcribed after the reply began takes the earlier number', () => {
        const { transcript, reported, at, live } = setup()
        transcript.onSessionStarted()
        // The manager speaks 6.0-7.0s; the reply is heard at 7.3s and is transcribed first.
        at(7_300)
        transcript.onClientSpeechStart()
        at(7_400)
        transcript.onDelta('client', { text: 'Слухаю вас,', startMs: 7_300, endMs: 7_700 })
        at(7_900)
        transcript.onDelta('manager', { text: 'Алло', startMs: 6_000, endMs: 7_000 })

        expect([...live().values()].sort((a, b) => a.index - b.index).map((turn) => [turn.index, turn.speaker])).toEqual([
            [0, 'manager'],
            [1, 'client'],
        ])

        at(8_500)
        transcript.onDelta('client', { text: ' хто це?', startMs: 7_800, endMs: 8_400 })
        at(15_000)
        transcript.tick()

        expect(reported.map((turn) => [turn.index, turn.speaker, turn.text, turn.startWallMs])).toEqual([
            [0, 'manager', 'Алло', 6_000],
            [1, 'client', 'Слухаю вас, хто це?', 7_300],
        ])
        expect(live().get(0)?.final).toBe(true)
        expect(live().get(1)?.text).toBe('Слухаю вас, хто це?')
    })

    test('overlapping speech keeps each speaker in one turn', () => {
        const { transcript, reported, at } = setup()
        transcript.onSessionStarted()
        at(2_100)
        transcript.onDelta('client', { text: 'Сума завелика,', startMs: 2_000, endMs: 2_800 })
        at(3_400)
        transcript.onDelta('manager', { text: 'Ага', startMs: 2_900, endMs: 3_100 })
        at(3_500)
        transcript.onDelta('client', { text: ' я конкретно про гроші.', startMs: 2_900, endMs: 4_000 })
        at(10_000)
        transcript.tick()

        expect(reported.map((turn) => [turn.speaker, turn.text])).toEqual([
            ['client', 'Сума завелика, я конкретно про гроші.'],
            ['manager', 'Ага'],
        ])
    })

    test('flush releases everything held, in speaking order', () => {
        const { transcript, reported, at } = setup()
        transcript.onSessionStarted()
        at(1_100)
        transcript.onDelta('client', { text: 'Ну, до побачення.', startMs: 1_000, endMs: 1_500 })
        at(1_400)
        transcript.onDelta('manager', { text: 'До', startMs: 800, endMs: 1_000 })
        transcript.flush()

        expect(reported.map((turn) => turn.text)).toEqual(['До', 'Ну, до побачення.'])
    })

    test('fragments without timing fall back to their arrival', () => {
        const { transcript, reported, at } = setup()
        transcript.onSessionStarted()
        at(4_000)
        transcript.onDelta('manager', { text: 'Алло' })
        transcript.flush()

        expect(reported.map((turn) => [turn.text, turn.startWallMs])).toEqual([['Алло', 4_000]])
    })
})

describe('DuplexTranscript timeline calibration', () => {
    // From a real call: the model timeline runs 2s behind the recording.
    const TIMELINE_LAG_MS = 2_000

    test('replies tie the timeline to the recording, so the manager lands where it was said', () => {
        const { transcript, reported, at } = setup()
        transcript.onSessionStarted()
        // The client's reply is heard at 18.45s; its text arrived a moment earlier.
        at(18_300)
        transcript.onDelta('client', { text: 'Ну, добрий день.', startMs: 18_450 - TIMELINE_LAG_MS, endMs: 17_400 })
        at(18_450)
        transcript.onClientSpeechStart()
        // The manager speaks at 23.6s; the text arrives 1.3s later.
        at(24_900)
        transcript.onDelta('manager', {
            text: 'Теж з добровільного медичного',
            startMs: 23_600 - TIMELINE_LAG_MS,
            endMs: 24_900 - TIMELINE_LAG_MS,
        })
        at(40_000)
        transcript.tick()

        expect(reported.map((turn) => [turn.speaker, turn.startWallMs])).toEqual([
            ['client', 18_450],
            ['manager', 23_600],
        ])
    })

    test('a reply whose audio starts before its text arrives is calibrated too', () => {
        const { transcript, reported, at } = setup()
        transcript.onSessionStarted()
        at(28_750)
        transcript.onClientSpeechStart()
        at(29_200)
        transcript.onDelta('client', { text: 'Ага, тобто', startMs: 28_750 - TIMELINE_LAG_MS, endMs: 27_100 })
        at(43_300)
        transcript.onDelta('manager', { text: 'Ну, це ваші проблеми', startMs: 42_000 - TIMELINE_LAG_MS, endMs: 41_200 })
        at(60_000)
        transcript.tick()

        expect(reported.map((turn) => turn.startWallMs)).toEqual([28_750, 42_000])
    })

    test('a speech start far from any reply text calibrates nothing', () => {
        const { transcript, reported, at } = setup()
        transcript.onSessionStarted()
        at(1_000)
        transcript.onClientSpeechStart()
        at(9_000)
        transcript.onDelta('client', { text: 'Алло', startMs: 5_000, endMs: 5_400 })
        transcript.flush()

        // No calibration: the arrival bound places it (9.0s - 5.4s + 5.0s).
        expect(reported.map((turn) => turn.startWallMs)).toEqual([8_600])
    })

    test('a later reply corrects turns still waiting to be released', () => {
        const { transcript, reported, at } = setup()
        transcript.onSessionStarted()
        // Before any reply, the manager is placed by its arrival: 2.5s - 0.9s + 0.5s = 2.1s.
        at(2_500)
        transcript.onDelta('manager', { text: 'Алло', startMs: 500, endMs: 900 })
        at(3_000)
        transcript.onClientSpeechStart()
        transcript.onDelta('client', { text: 'Слухаю', startMs: 1_000, endMs: 1_400 })
        transcript.flush()

        // The reply shows the timeline lags the wall clock by 2s: the manager spoke at 2.5s.
        expect(reported.map((turn) => [turn.speaker, turn.startWallMs])).toEqual([
            ['manager', 2_500],
            ['client', 3_000],
        ])
    })
})

