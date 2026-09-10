import { describe, expect, test } from 'bun:test'
import { VADEventType, type VAD } from '@livekit/agents'
import { AudioFrame } from '@livekit/rtc-node'
import { GATE_WATCHDOG_MS, SpeechGate } from './speech-gate.js'

const SAMPLE_RATE = 24_000
const SAMPLES = 240

function loudFrame(): AudioFrame {
    const data = new Int16Array(SAMPLES)
    data.fill(4_000)
    return new AudioFrame(data, SAMPLE_RATE, 1, SAMPLES)
}

function isSilent(frame: AudioFrame): boolean {
    return frame.data.every((sample) => sample === 0)
}

/** A VAD whose stream never emits on its own: the test drives the gate through `apply`. */
function stubVad(pushed: AudioFrame[]): VAD {
    const stream = {
        pushFrame: (frame: AudioFrame): void => {
            pushed.push(frame)
        },
        close: (): void => {},
        [Symbol.asyncIterator]: (): AsyncIterator<never> => ({
            next: () => new Promise<IteratorResult<never>>(() => {}),
        }),
    }
    return { stream: () => stream } as unknown as VAD
}

function gateAt(nowRef: { value: number }, pushed: AudioFrame[] = []): SpeechGate {
    return new SpeechGate(stubVad(pushed), {
        releaseMs: 150,
        clock: { now: () => nowRef.value },
    })
}

describe('SpeechGate', () => {
    test('replaces audio with silence until the VAD hears speech', () => {
        const now = { value: 1_000 }
        const gate = gateAt(now)

        expect(isSilent(gate.process(loudFrame()))).toBe(true)

        gate.apply(VADEventType.INFERENCE_DONE, 40)
        expect(isSilent(gate.process(loudFrame()))).toBe(false)
    })

    test('opens on accumulated speech, before start-of-speech is committed', () => {
        const now = { value: 1_000 }
        const gate = gateAt(now)

        // START_OF_SPEECH lands a window later than the first speech-bearing inference; waiting
        // for it would clip the attack of the first syllable.
        gate.apply(VADEventType.INFERENCE_DONE, 20)
        expect(isSilent(gate.process(loudFrame()))).toBe(false)
    })

    test('ignores an inference window that carried no speech', () => {
        const now = { value: 1_000 }
        const gate = gateAt(now)

        gate.apply(VADEventType.INFERENCE_DONE, 0)
        expect(isSilent(gate.process(loudFrame()))).toBe(true)
    })

    test('holds the gate open for the release window after end of speech', () => {
        const now = { value: 1_000 }
        const gate = gateAt(now)

        gate.apply(VADEventType.START_OF_SPEECH)
        gate.apply(VADEventType.END_OF_SPEECH)

        now.value = 1_100
        expect(isSilent(gate.process(loudFrame()))).toBe(false)

        now.value = 1_151
        expect(isSilent(gate.process(loudFrame()))).toBe(true)
    })

    test('feeds every frame to the VAD, including the ones it mutes', () => {
        const now = { value: 1_000 }
        const pushed: AudioFrame[] = []
        const gate = gateAt(now, pushed)

        gate.process(loudFrame())
        gate.process(loudFrame())

        // Gating what the VAD itself listens to would latch the gate shut for the whole call.
        expect(pushed).toHaveLength(2)
        expect(pushed.every((frame) => !isSilent(frame))).toBe(true)
    })

    test('fails open when the VAD produces no events at all', () => {
        const now = { value: 1_000 }
        const gate = gateAt(now)

        gate.process(loudFrame())
        expect(gate.isEnabled()).toBe(true)

        now.value = 1_000 + GATE_WATCHDOG_MS
        expect(isSilent(gate.process(loudFrame()))).toBe(false)
        expect(gate.isEnabled()).toBe(false)
    })

    test('keeps the manager audible once it has failed open', () => {
        const now = { value: 1_000 }
        const gate = gateAt(now)
        now.value = 1_000 + GATE_WATCHDOG_MS
        gate.process(loudFrame())

        // AudioStream skips a disabled processor, so a later close must not re-arm it.
        gate.close()
        expect(gate.isEnabled()).toBe(false)
    })

    test('counts the frames it muted', () => {
        const now = { value: 1_000 }
        const gate = gateAt(now)

        gate.process(loudFrame())
        gate.process(loudFrame())
        gate.apply(VADEventType.START_OF_SPEECH)
        gate.process(loudFrame())

        expect(gate.gatedFrameCount()).toBe(2)
    })
})
