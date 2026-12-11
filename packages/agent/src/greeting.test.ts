import { voice } from '@livekit/agents'
import { describe, expect, test } from 'bun:test'
import {
    AGENT_AUDIO_SUBSCRIBED,
    greetOnManagerJoin,
    promptOpening,
    startAgentFirstGreeting,
    waitForBrowserAudio,
    type GreetingOutcome,
} from './greeting.js'
import {
    AGENT_AUDIO_SUBSCRIBED_WAIT_MS,
    BROWSER_AUDIO_READY_WAIT_MS,
    GEMINI_OPENING_INSTRUCTION,
    GPT_LIVE_OPENING_INSTRUCTION,
    GREETING_MEDIA_SETTLE_MS,
} from './runtime-constants.js'
import { ServerInitiatedSpeech, type PromptedSpeech } from './speech-prompt.js'

function never(): Promise<never> {
    return new Promise(() => undefined)
}

describe('greetOnManagerJoin', () => {
    test('greets once the manager is in the room', async () => {
        const order: string[] = []
        const outcomes: GreetingOutcome[] = []

        const result = await greetOnManagerJoin({
            waitForManager: async () => {
                order.push('joined')
            },
            greet: () => {
                order.push('greeted')
            },
            timeoutMs: 5_000,
            sleep: never,
            onOutcome: (outcome) => outcomes.push(outcome),
        })

        expect(result).toBe('greeted')
        expect(order).toEqual(['joined', 'greeted'])
        expect(outcomes).toEqual(['greeted'])
    })

    test('greets anyway when the manager never shows up', async () => {
        let greeted = false

        const result = await greetOnManagerJoin({
            waitForManager: never,
            greet: () => {
                greeted = true
            },
            timeoutMs: 0,
            sleep: async () => undefined,
        })

        expect(result).toBe('timeout')
        expect(greeted).toBe(true)
    })

    test('greets anyway when the wait itself fails', async () => {
        let greeted = false

        const result = await greetOnManagerJoin({
            waitForManager: () => Promise.reject(new Error('room gone')),
            greet: () => {
                greeted = true
            },
            timeoutMs: 5_000,
            sleep: never,
        })

        expect(result).toBe('error')
        expect(greeted).toBe(true)
    })

    test('greets exactly once', async () => {
        let greetCount = 0

        await greetOnManagerJoin({
            waitForManager: async () => undefined,
            greet: () => {
                greetCount += 1
            },
            timeoutMs: 0,
            sleep: async () => undefined,
        })

        expect(greetCount).toBe(1)
    })

    test('waits for the audio subscription to settle before greeting', async () => {
        const waits: number[] = []
        const order: string[] = []

        await greetOnManagerJoin({
            waitForManager: async () => {
                order.push('joined')
            },
            greet: () => {
                order.push('greeted')
            },
            timeoutMs: 5_000,
            settleMs: 1_250,
            sleep: async (ms) => {
                waits.push(ms)
            },
        })

        // The timeout branch is registered in the race too; the actual settle wait is last.
        expect(waits).toEqual([5_000, 1_250])
        expect(order).toEqual(['joined', 'greeted'])
    })
})

describe('promptOpening', () => {
    function recorder(): {
        asked: (string | undefined)[]
        directed: string[]
        promptSpeech: (instruction: string | undefined) => ServerInitiatedSpeech
        directSpeech: (instruction: string) => ServerInitiatedSpeech
    } {
        const asked: (string | undefined)[] = []
        const directed: string[] = []
        return {
            asked,
            directed,
            promptSpeech: (instruction) => {
                asked.push(instruction)
                return new ServerInitiatedSpeech(1)
            },
            directSpeech: (instruction) => {
                directed.push(instruction)
                return new ServerInitiatedSpeech(1)
            },
        }
    }

    test('GPT-Live is directed with an opening that leaves room for a manager already talking', () => {
        const calls = recorder()
        promptOpening({ provider: 'openai', promptSpeech: calls.promptSpeech, directSpeech: calls.directSpeech })

        expect(calls.directed).toEqual([GPT_LIVE_OPENING_INSTRUCTION])
        expect(calls.asked).toEqual([])
    })

    test('other models are still asked, Gemini with its own opening', () => {
        const calls = recorder()
        promptOpening({ provider: 'openai', promptSpeech: calls.promptSpeech, directSpeech: null })
        promptOpening({ provider: 'gemini', promptSpeech: calls.promptSpeech, directSpeech: null })

        expect(calls.asked).toEqual([undefined, GEMINI_OPENING_INSTRUCTION])
        expect(calls.directed).toEqual([])
    })
})


type Listener = (event: { newState?: string; userInitiated?: boolean }) => void

class FakeSession {
    private readonly listeners = new Map<string, Set<Listener>>()

    on(event: string, listener: Listener): void {
        const set = this.listeners.get(event) ?? new Set<Listener>()
        set.add(listener)
        this.listeners.set(event, set)
    }

    off(event: string, listener: Listener): void {
        this.listeners.get(event)?.delete(listener)
    }

    emit(event: string, newState: string): void {
        for (const listener of Array.from(this.listeners.get(event) ?? [])) {
            listener({ newState })
        }
    }

    emitSpeechCreated(userInitiated: boolean): void {
        for (const listener of Array.from(this.listeners.get(voice.AgentSessionEventTypes.SpeechCreated) ?? [])) {
            listener({ userInitiated })
        }
    }

    asSession(): voice.AgentSession {
        return this as unknown as voice.AgentSession
    }
}

class TimelineSpeech implements PromptedSpeech {
    constructor(
        private readonly id: number,
        private readonly timeline: string[],
    ) {}

    waitForPlayout(): Promise<void> {
        return new Promise(() => undefined)
    }

    interrupt(): void {
        this.timeline.push(`interrupt ${this.id}`)
    }
}

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms)
    })
}

interface GreetingRig {
    session: FakeSession
    timeline: string[]
    inFlight: () => number
}

function startGreeting(direct: boolean): GreetingRig {
    const session = new FakeSession()
    const timeline: string[] = []
    let requested = 0
    const request = (): PromptedSpeech => {
        requested += 1
        timeline.push(`request ${requested}`)
        return new TimelineSpeech(requested, timeline)
    }
    startAgentFirstGreeting({
        session: session.asSession(),
        sessionId: 'session-1',
        provider: 'openai',
        promptSpeech: request,
        directSpeech: direct ? request : null,
        waitForListener: () => Promise.resolve(),
        hasManagerSpoken: () => false,
        settleMs: 0,
        retryDelayMs: 10,
    })
    return {
        session,
        timeline,
        inFlight: () =>
            timeline.filter((entry) => entry.startsWith('request')).length -
            timeline.filter((entry) => entry.startsWith('interrupt')).length,
    }
}

describe('startAgentFirstGreeting', () => {
    test('a slow first greeting is cancelled before the retry, so two greetings never queue up', async () => {
        const rig = startGreeting(false)
        await wait(60)

        expect(rig.timeline).toEqual(['request 1', 'interrupt 1', 'request 2'])
        expect(rig.inFlight()).toBe(1)
    })

    test('a greeting that started speaking is neither cancelled nor repeated', async () => {
        const rig = startGreeting(false)
        await wait(1)
        rig.session.emit(voice.AgentSessionEventTypes.AgentStateChanged, 'speaking')
        await wait(60)

        expect(rig.timeline).toEqual(['request 1'])
    })

    test('a full-duplex model whose opening direction got no reply is directed once more', async () => {
        const rig = startGreeting(true)
        await wait(60)

        expect(rig.timeline).toEqual(['request 1', 'interrupt 1', 'request 2'])
    })

    test('a reply the model already started is not requested again, so the client greets once', async () => {
        const rig = startGreeting(true)
        await wait(1)
        rig.session.emitSpeechCreated(false)
        await wait(60)

        expect(rig.timeline).toEqual(['request 1'])
    })

    test('the speech handle of the request itself does not count as a started reply', async () => {
        const rig = startGreeting(false)
        await wait(1)
        rig.session.emitSpeechCreated(true)
        await wait(60)

        expect(rig.timeline).toEqual(['request 1', 'interrupt 1', 'request 2'])
    })

    test('the manager speaking first drops the unplayed greeting', async () => {
        const rig = startGreeting(false)
        await wait(1)
        rig.session.emit(voice.AgentSessionEventTypes.UserStateChanged, 'speaking')

        expect(rig.timeline).toEqual(['request 1', 'interrupt 1'])
    })
})

describe('waitForBrowserAudio', () => {
    test('the first line is requested within 5 s of the participant joining without a browser-ready signal', async () => {
        const waits: number[] = []
        await waitForBrowserAudio({
            waitForParticipant: () => Promise.resolve(),
            isReady: () => false,
            ready: new Promise(() => undefined),
            maxWaitMs: BROWSER_AUDIO_READY_WAIT_MS,
            sleep: async (ms) => {
                waits.push(ms)
            },
        })

        expect(waits).toEqual([BROWSER_AUDIO_READY_WAIT_MS])
        expect(BROWSER_AUDIO_READY_WAIT_MS + GREETING_MEDIA_SETTLE_MS).toBeLessThanOrEqual(5_000)
    })

    test('a browser that is already ready is not waited for', async () => {
        const waits: number[] = []
        await waitForBrowserAudio({
            waitForParticipant: () => Promise.resolve(),
            isReady: () => true,
            ready: new Promise(() => undefined),
            maxWaitMs: BROWSER_AUDIO_READY_WAIT_MS,
            sleep: async (ms) => {
                waits.push(ms)
            },
        })

        expect(waits).toEqual([])
    })

    test('the first line waits until the browser has subscribed to the agent audio', async () => {
        const order: string[] = []
        let subscribe!: () => void
        const subscribed = new Promise<void>((resolve) => {
            subscribe = resolve
        })
        const waiting = waitForBrowserAudio({
            waitForParticipant: () => Promise.resolve(),
            isReady: () => true,
            ready: never(),
            maxWaitMs: BROWSER_AUDIO_READY_WAIT_MS,
            isSubscribed: () => false,
            subscribed,
            maxSubscribeWaitMs: AGENT_AUDIO_SUBSCRIBED_WAIT_MS,
            sleep: never,
        }).then(() => order.push('done'))

        await Promise.resolve()
        await Promise.resolve()
        expect(order).toEqual([])
        subscribe()
        await waiting
        expect(order).toEqual(['done'])
    })

    test('an already subscribed track is not waited for', async () => {
        const waits: number[] = []
        await waitForBrowserAudio({
            waitForParticipant: () => Promise.resolve(),
            isReady: () => true,
            ready: never(),
            maxWaitMs: BROWSER_AUDIO_READY_WAIT_MS,
            isSubscribed: () => true,
            subscribed: never(),
            maxSubscribeWaitMs: AGENT_AUDIO_SUBSCRIBED_WAIT_MS,
            sleep: async (ms) => {
                waits.push(ms)
            },
        })

        expect(waits).toEqual([])
    })

    test('a subscription that never lands is waited for at most the cap', async () => {
        const waits: number[] = []
        await waitForBrowserAudio({
            waitForParticipant: () => Promise.resolve(),
            isReady: () => false,
            ready: never(),
            maxWaitMs: BROWSER_AUDIO_READY_WAIT_MS,
            isSubscribed: () => false,
            subscribed: never(),
            maxSubscribeWaitMs: AGENT_AUDIO_SUBSCRIBED_WAIT_MS,
            sleep: async (ms) => {
                waits.push(ms)
            },
        })

        expect(waits.sort((a, b) => a - b)).toEqual([BROWSER_AUDIO_READY_WAIT_MS, AGENT_AUDIO_SUBSCRIBED_WAIT_MS])
    })
})

describe('greeting settle after the agent audio subscription', () => {
    test('a confirmed subscription uses the short settle instead of the blind one', async () => {
        const waits: number[] = []
        await greetOnManagerJoin({
            waitForManager: () => Promise.resolve(AGENT_AUDIO_SUBSCRIBED),
            greet: () => undefined,
            timeoutMs: 5_000,
            settleMs: 1_250,
            subscribedSettleMs: 300,
            sleep: (ms) => {
                if (ms === 5_000) {
                    return never()
                }
                waits.push(ms)
                return Promise.resolve()
            },
        })

        expect(waits).toEqual([300])
    })

    test('an unconfirmed subscription keeps the full settle', async () => {
        const waits: number[] = []
        await greetOnManagerJoin({
            waitForManager: () => Promise.resolve(undefined),
            greet: () => undefined,
            timeoutMs: 5_000,
            settleMs: 1_250,
            subscribedSettleMs: 300,
            sleep: (ms) => {
                if (ms === 5_000) {
                    return never()
                }
                waits.push(ms)
                return Promise.resolve()
            },
        })

        expect(waits).toEqual([1_250])
    })
})
