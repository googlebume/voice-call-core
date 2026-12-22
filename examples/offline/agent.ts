// An agent with a voice model of its own. It needs no AI keys: it "hears" how long you made a
// sound and "speaks" in beeps. Replace the three classes with real ones to add any provider.
import { llm, stt, tts, type APIConnectOptions } from '@livekit/agents'
import { AudioFrame } from '@livekit/rtc-node'
import { createVoiceAgent, runWorker } from '@voice-call-core/agent'

const RATE = 24_000
/** A sound this long is a goodbye, a shorter one is a hello. */
const GOODBYE_MS = 1500

class BeepTts extends tts.TTS {
    label = 'offline.BeepTts'
    constructor() {
        super(RATE, 1, { streaming: false })
    }
    synthesize(text: string, options?: APIConnectOptions, signal?: AbortSignal) {
        return new Beeps(text, this, options, signal)
    }
    stream(): tts.SynthesizeStream {
        throw new Error('this model speaks whole phrases only')
    }
}

class Beeps extends tts.ChunkedStream {
    label = 'offline.Beeps'
    protected async run() {
        const samples = Int16Array.from({ length: (RATE * 6) / 10 }, (_, i) => 6000 * Math.sin((2 * Math.PI * 440 * i) / RATE))
        const frame = new AudioFrame(samples, RATE, 1, samples.length)
        this.queue.put({ requestId: 'beep', segmentId: 'beep', frame, final: true })
        this.queue.close()
    }
}

class LoudnessStt extends stt.STT {
    label = 'offline.LoudnessStt'
    constructor() {
        super({ streaming: true, interimResults: false })
    }
    protected _recognize(): Promise<stt.SpeechEvent> {
        throw new Error('this model listens to a stream only')
    }
    stream() {
        return new Loudness(this)
    }
}

class Loudness extends stt.SpeechStream {
    label = 'offline.Loudness'
    protected async run() {
        let loudMs = 0
        let quietMs = 0
        for await (const frame of this.input) {
            if (typeof frame === 'symbol') {
                continue
            }
            const ms = (frame.samplesPerChannel / frame.sampleRate) * 1000
            if (frame.data.some((sample) => Math.abs(sample) > 1500)) {
                if (loudMs === 0) {
                    this.queue.put({ type: stt.SpeechEventType.START_OF_SPEECH })
                }
                loudMs += ms
                quietMs = 0
                continue
            }
            quietMs += ms
            if (loudMs > 0 && quietMs > 400) {
                const text = loudMs >= GOODBYE_MS ? 'goodbye' : 'hello'
                const heard = { text, language: 'en', startTime: 0, endTime: 0, confidence: 1 } as stt.SpeechData
                this.queue.put({ type: stt.SpeechEventType.FINAL_TRANSCRIPT, alternatives: [heard] })
                this.queue.put({ type: stt.SpeechEventType.END_OF_SPEECH, alternatives: [heard] })
                loudMs = 0
            }
        }
    }
}

type ChatOptions = Parameters<llm.LLM['chat']>[0]

class Parrot extends llm.LLM {
    label() {
        return 'offline.Parrot'
    }
    chat(options: ChatOptions): llm.LLMStream {
        return new ParrotReply(this, {
            chatCtx: options.chatCtx,
            ...(options.toolCtx === undefined ? {} : { toolCtx: options.toolCtx }),
            connOptions: options.connOptions ?? { maxRetry: 0, retryIntervalMs: 0, timeoutMs: 10_000 },
        } as ConstructorParameters<typeof llm.LLMStream>[1])
    }
}

class ParrotReply extends llm.LLMStream {
    protected async run() {
        const last = this.chatCtx.items.at(-1)
        if (last?.type === 'function_call_output') {
            return
        }
        const heard = last?.type === 'message' && last.role === 'user' ? (last.textContent ?? '') : ''
        const say = (content: string) => this.queue.put({ id: 'parrot', delta: { role: 'assistant', content } })
        if (heard.includes('goodbye')) {
            say('Goodbye, it was nice to talk.')
            const call = llm.FunctionCall.create({ callId: `bye-${Date.now()}`, name: 'end_call', args: '{"outcome":"finished"}' })
            this.queue.put({ id: 'parrot', delta: { role: 'assistant', toolCalls: [call] } })
            return
        }
        say(heard === '' ? 'Hello, I am an agent without any AI.' : `You said: ${heard}.`)
    }
}

export default createVoiceAgent({
    providers: {
        offline: () => ({
            llm: new Parrot(),
            sessionOptions: { stt: new LoudnessStt(), tts: new BeepTts(), turnHandling: { turnDetection: 'stt' } },
        }),
    },
})

runWorker(import.meta.url)
