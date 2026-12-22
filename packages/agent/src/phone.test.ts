import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { ParticipantKind, RoomEvent, type Room } from '@livekit/rtc-node'
import { createServerDeadlineProbe, resolveAgentEndReason } from './call-runtime.js'
import type { WorkerConfig } from './config.js'
import { ControlHandler, type ControlHandlerOptions } from './control.js'
import { runLineCheck } from './line-check.js'
import {
    LINE_CHECK_END_DELAY_MS,
    LINE_CHECK_SENTENCES,
    PHONE_FIRST_LINE_MAX_HOLD_MS,
    PHONE_FIRST_LINE_RETRY_MS,
    PHONE_LINE_SETTLE_MS,
    PhoneTiming,
    SIP_CALL_STATUS_ACTIVE,
    SIP_CALL_STATUS_ATTRIBUTE,
    acceptsControlMessages,
    isCallActive,
    isCalleeParticipant,
    isPhoneChannel,
    prewarmsRealtime,
    requestPhoneOpening,
    startPhoneFirstLine,
} from './phone.js'
import { GREETING_RETRY_DELAY_MS, PHONE_OPENING_INSTRUCTION } from './runtime-constants.js'
import { ServerInitiatedSpeech } from './speech-prompt.js'
import { attachCalleeHangup, awaitPhoneCallStart } from './phone-runtime.js'
import type { ParticipantLike } from './presence.js'
import { parseAgentConfig, type SessionChannel } from './session-config.js'

const workerConfig = {
    coreUrl: 'http://voice-orch.test',
    internalToken: 'x'.repeat(32),
    requestTimeoutMs: 1_000,
} as WorkerConfig
const originalFetch = globalThis.fetch

afterEach(() => {
    globalThis.fetch = originalFetch
})

interface FakeParticipant extends ParticipantLike {
    attributes: Record<string, string>
}

function sip(status?: string): FakeParticipant {
    return {
        identity: 'callee',
        info: { kind: ParticipantKind.SIP },
        attributes: status === undefined ? {} : { [SIP_CALL_STATUS_ATTRIBUTE]: status },
    }
}

function standard(): FakeParticipant {
    return { identity: 'browser', info: { kind: ParticipantKind.STANDARD }, attributes: {} }
}

interface FakeRoom {
    room: Room
    emitter: EventEmitter
    participants: Map<string, FakeParticipant>
}

function fakeRoom(): FakeRoom {
    const emitter = new EventEmitter()
    const participants = new Map<string, FakeParticipant>()
    const room = Object.assign(emitter, { remoteParticipants: participants })
    return { room: room as unknown as Room, emitter, participants }
}

interface FakeTimers {
    setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
    clearTimer: (timer: ReturnType<typeof setTimeout>) => void
    advance: (ms: number) => void
}

function fakeTimers(): FakeTimers {
    let now = 0
    let nextId = 1
    const timers = new Map<number, { at: number; fn: () => void }>()
    return {
        setTimer: (fn, ms) => {
            const id = nextId
            nextId += 1
            timers.set(id, { at: now + ms, fn })
            return id as unknown as ReturnType<typeof setTimeout>
        },
        clearTimer: (timer) => {
            timers.delete(timer as unknown as number)
        },
        advance: (ms) => {
            now += ms
            for (const [id, timer] of Array.from(timers.entries())) {
                if (timer.at <= now) {
                    timers.delete(id)
                    timer.fn()
                }
            }
        },
    }
}

async function flush(): Promise<void> {
    for (let i = 0; i < 10; i += 1) {
        await Promise.resolve()
    }
}

interface StartHarness {
    events: string[]
    room: FakeRoom
    shutdown: () => void
    result: Promise<string>
    settles: number[]
}

function startPhone(channel: SessionChannel, existing: FakeParticipant[] = []): StartHarness {
    const events: string[] = []
    const room = fakeRoom()
    for (const participant of existing) {
        room.participants.set(participant.identity, participant)
    }
    const settles: number[] = []
    let shutdownCallback: () => void = () => undefined
    const result = awaitPhoneCallStart({
        room: room.room,
        channel,
        connect: () => Promise.resolve(),
        postAgentReady: async (): Promise<void> => {
            events.push('agent_ready')
        },
        onShutdown: (callback) => {
            shutdownCallback = callback
        },
        sleep: async (ms) => {
            settles.push(ms)
        },
    })
    return {
        events,
        room,
        shutdown: () => {
            shutdownCallback()
        },
        result,
        settles,
    }
}

describe('W01 session channel', () => {
    const base = { system_prompt: 'prompt', greeting_mode: 'agent_first' }

    test('a missing or unknown channel means browser', () => {
        expect(parseAgentConfig(base, 's').channel).toBe('browser')
        expect(parseAgentConfig({ ...base, channel: 'fax' }, 's').channel).toBe('browser')
    })

    test('phone and line_check are kept', () => {
        expect(parseAgentConfig({ ...base, channel: 'phone' }, 's').channel).toBe('phone')
        expect(parseAgentConfig({ ...base, channel: 'line_check' }, 's').channel).toBe('line_check')
    })
})

describe('W02 isCalleeParticipant', () => {
    test.each([
        ['browser', true, false],
        ['phone', false, true],
        ['line_check', false, true],
    ] as const)('%s: STANDARD %p, SIP %p', (channel, standardResult, sipResult) => {
        expect(isCalleeParticipant(standard(), channel)).toBe(standardResult)
        expect(isCalleeParticipant(sip(), channel)).toBe(sipResult)
    })

    test('the phone channels', () => {
        expect(isPhoneChannel('browser')).toBe(false)
        expect(isPhoneChannel('phone')).toBe(true)
        expect(isPhoneChannel('line_check')).toBe(true)
    })
})

describe('W03 isCallActive', () => {
    test('only the active status counts', () => {
        expect(isCallActive(sip(SIP_CALL_STATUS_ACTIVE))).toBe(true)
        expect(isCallActive(sip('ringing'))).toBe(false)
        expect(isCallActive(sip())).toBe(false)
    })
})

describe('W04 agent_ready', () => {
    test('a phone job posts agent_ready first, before the call is active', async () => {
        const harness = startPhone('phone')
        await flush()
        expect(harness.events).toEqual(['agent_ready'])
        harness.room.emitter.emit(RoomEvent.ParticipantConnected, sip(SIP_CALL_STATUS_ACTIVE))
        expect(await harness.result).toBe('active')
        harness.events.push('started')
        expect(harness.events).toEqual(['agent_ready', 'started'])
    })

    test('a browser job does not run the phone start', () => {
        expect(isPhoneChannel('browser')).toBe(false)
    })
})

describe('W05 active call', () => {
    test('started waits for the attribute change from ringing to active', async () => {
        const callee = sip('ringing')
        const harness = startPhone('phone')
        let resolved = false
        void harness.result.then(() => {
            resolved = true
        })
        await flush()
        harness.room.emitter.emit(RoomEvent.ParticipantConnected, callee)
        await flush()
        expect(resolved).toBe(false)
        expect(harness.settles).toEqual([])

        callee.attributes[SIP_CALL_STATUS_ATTRIBUTE] = SIP_CALL_STATUS_ACTIVE
        harness.room.emitter.emit(RoomEvent.ParticipantAttributesChanged, { [SIP_CALL_STATUS_ATTRIBUTE]: 'active' }, callee)
        expect(await harness.result).toBe('active')
        expect(harness.settles).toEqual([PHONE_LINE_SETTLE_MS])
    })

    test('a callee already active in the room counts', async () => {
        const harness = startPhone('phone', [sip(SIP_CALL_STATUS_ACTIVE)])
        expect(await harness.result).toBe('active')
    })

    test('a browser participant does not activate a phone call', async () => {
        const harness = startPhone('phone')
        let resolved = false
        void harness.result.then(() => {
            resolved = true
        })
        await flush()
        harness.room.emitter.emit(RoomEvent.ParticipantConnected, standard())
        await flush()
        expect(resolved).toBe(false)
        harness.shutdown()
        expect(await harness.result).toBe('shutdown')
    })
})

describe('W06 and W07 first line (AC5, AC6)', () => {
    interface FirstLineHarness {
        timers: FakeTimers
        requests: number
        inputEnabled: boolean
        inputLog: boolean[]
        requested: number
        line: ReturnType<typeof startPhoneFirstLine>
    }

    function startFirstLine(): FirstLineHarness {
        const timers = fakeTimers()
        const harness = {
            timers,
            requests: 0,
            inputEnabled: true,
            inputLog: [] as boolean[],
            requested: 0,
        } as FirstLineHarness
        harness.line = startPhoneFirstLine({
            sessionId: 's',
            request: () => {
                harness.requests += 1
                return new ServerInitiatedSpeech(1)
            },
            setInputEnabled: (enabled) => {
                harness.inputEnabled = enabled
                harness.inputLog.push(enabled)
            },
            onRequested: () => {
                harness.requested += 1
            },
            ...timers,
        })
        return harness
    }

    test('the first line is requested at once, with no wait for the callee', () => {
        const harness = startFirstLine()
        expect(harness.requests).toBe(1)
        expect(harness.requested).toBe(1)
        expect(harness.inputEnabled).toBe(false)
    })

    test('the phone opening says who calls and why, with interruptions disabled', () => {
        const asked: { instruction: string | undefined; allowInterruptions: boolean | undefined }[] = []
        const prompt = (
            instruction: string | undefined,
            options: { allowInterruptions?: boolean; toolChoice?: 'none' } = {},
        ): ServerInitiatedSpeech => {
            asked.push({ instruction, allowInterruptions: options.allowInterruptions })
            return new ServerInitiatedSpeech(1)
        }
        requestPhoneOpening(prompt)
        requestPhoneOpening(prompt, { profile: 'interview', locale: 'uk' })
        expect(asked).toEqual([
            { instruction: PHONE_OPENING_INSTRUCTION, allowInterruptions: false },
            { instruction: PHONE_OPENING_INSTRUCTION, allowInterruptions: false },
        ])
    })

    test('a callee "Алло" during the first line is not heard, so it cannot trigger a second greeting', () => {
        const harness = startFirstLine()
        const heardByModel: string[] = []
        const calleeSays = (text: string): void => {
            if (harness.inputEnabled) {
                heardByModel.push(text)
            }
        }
        harness.line.onAgentState('thinking')
        harness.line.onAgentState('speaking')
        calleeSays('Алло')
        harness.timers.advance(GREETING_RETRY_DELAY_MS * 3)
        expect(heardByModel).toEqual([])
        expect(harness.requests).toBe(1)

        harness.line.onAgentState('listening')
        expect(harness.inputEnabled).toBe(true)
        calleeSays('Так, слухаю')
        harness.timers.advance(PHONE_FIRST_LINE_MAX_HOLD_MS * 2)
        expect(heardByModel).toEqual(['Так, слухаю'])
        expect(harness.requests).toBe(1)
        expect(harness.inputLog).toEqual([false, true])
    })

    test('a slow opening is not asked for twice before the phone retry delay', () => {
        const harness = startFirstLine()
        harness.timers.advance(7_000)
        expect(harness.requests).toBe(1)
        harness.line.onAgentState('speaking')
        harness.timers.advance(PHONE_FIRST_LINE_RETRY_MS)
        expect(harness.requests).toBe(1)
    })

    test('no reply in time: one retry, then the callee is heard again at the hold limit', () => {
        const harness = startFirstLine()
        harness.timers.advance(PHONE_FIRST_LINE_RETRY_MS)
        expect(harness.requests).toBe(2)
        harness.timers.advance(PHONE_FIRST_LINE_RETRY_MS)
        expect(harness.requests).toBe(2)
        expect(harness.inputEnabled).toBe(false)
        harness.timers.advance(PHONE_FIRST_LINE_MAX_HOLD_MS)
        expect(harness.inputEnabled).toBe(true)
        expect(harness.requested).toBe(1)
    })

    test('a disposed first line stops its timers and does not retry', () => {
        const harness = startFirstLine()
        harness.line.dispose()
        harness.timers.advance(PHONE_FIRST_LINE_MAX_HOLD_MS)
        expect(harness.requests).toBe(1)
    })

    test('a failed request opens the input at once', () => {
        const timers = fakeTimers()
        const inputLog: boolean[] = []
        startPhoneFirstLine({
            sessionId: 's',
            request: () => {
                throw new Error('session not running')
            },
            setInputEnabled: (enabled) => {
                inputLog.push(enabled)
            },
            ...timers,
        })
        expect(inputLog).toEqual([false, true])
    })
})

describe('pre-warm and timing (AC8, AC9)', () => {
    test('only token-billed providers are pre-warmed', () => {
        expect(prewarmsRealtime({ provider: 'openai', realtimeModel: 'gpt-realtime-2.1' })).toBe(true)
        expect(prewarmsRealtime({ provider: 'gemini', realtimeModel: 'gemini-3.1-flash-live' })).toBe(true)
        expect(prewarmsRealtime({ provider: 'openai', realtimeModel: 'gpt-live-1' })).toBe(false)
    })

    test('phone_timing logs each milestone once with the time since the answer', () => {
        let now = 1_000
        const lines: Record<string, unknown>[] = []
        const timing = new PhoneTiming('s', true, () => now, (fields) => lines.push(fields))
        timing.mark('realtime_ready')
        now = 4_000
        timing.mark('call_active')
        now = 4_050
        timing.mark('first_line_requested')
        now = 4_900
        timing.mark('first_agent_audio')
        timing.mark('first_agent_audio')
        expect(lines.map((line) => [line['event'], line['since_call_active_ms']])).toEqual([
            ['realtime_ready', null],
            ['call_active', 0],
            ['first_line_requested', 50],
            ['first_agent_audio', 900],
        ])
        expect(lines.every((line) => line['session_id'] === 's' && typeof line['at_ms'] === 'number')).toBe(true)
    })

    test('call_active is reported before the line settle', async () => {
        const order: string[] = []
        const room = fakeRoom()
        room.participants.set('callee', sip(SIP_CALL_STATUS_ACTIVE))
        const result = await awaitPhoneCallStart({
            room: room.room,
            channel: 'phone',
            connect: () => Promise.resolve(),
            postAgentReady: () => Promise.resolve(),
            onShutdown: () => undefined,
            onActive: () => order.push('active'),
            sleep: async () => {
                order.push('settle')
            },
        })
        expect(result).toBe('active')
        expect(order).toEqual(['active', 'settle'])
    })
})

describe('W08 callee hangup', () => {
    test('the SIP participant leaves: ended / user_hangup at once, no detach, no grace', () => {
        const room = fakeRoom()
        const calls: string[] = []
        const control = {
            endSession: (reason: string): void => {
                calls.push(`ended:${reason}`)
            },
            detachSession: (): void => {
                calls.push('user_left')
            },
        }
        const handle = attachCalleeHangup({
            room: room.room,
            channel: 'phone',
            sessionId: 's',
            onHangup: () => {
                control.endSession('user_hangup')
            },
        })
        room.emitter.emit(RoomEvent.ParticipantDisconnected, standard())
        expect(calls).toEqual([])
        room.emitter.emit(RoomEvent.ParticipantDisconnected, sip(SIP_CALL_STATUS_ACTIVE))
        room.emitter.emit(RoomEvent.ParticipantDisconnected, sip(SIP_CALL_STATUS_ACTIVE))
        expect(calls).toEqual(['ended:user_hangup'])
        expect(handle.waiting).toBe(false)
        expect(room.emitter.listenerCount(RoomEvent.ParticipantDisconnected)).toBe(0)
    })

    test('a callee who left before the hangup watch started ends the call', async () => {
        const room = fakeRoom()
        const onHangup = mock()
        attachCalleeHangup({ room: room.room, channel: 'phone', sessionId: 's', onHangup })
        await flush()
        expect(onHangup).toHaveBeenCalledTimes(1)
        expect(room.emitter.listenerCount(RoomEvent.ParticipantDisconnected)).toBe(0)
    })

    test('a callee still in the room keeps the call', async () => {
        const room = fakeRoom()
        room.participants.set('callee', sip(SIP_CALL_STATUS_ACTIVE))
        const onHangup = mock()
        attachCalleeHangup({ room: room.room, channel: 'phone', sessionId: 's', onHangup })
        await flush()
        expect(onHangup).not.toHaveBeenCalled()
    })

    test('a stopped handle ignores a later leave', () => {
        const room = fakeRoom()
        const onHangup = mock()
        const handle = attachCalleeHangup({ room: room.room, channel: 'phone', sessionId: 's', onHangup })
        handle.stop()
        room.emitter.emit(RoomEvent.ParticipantDisconnected, sip())
        expect(onHangup).not.toHaveBeenCalled()
    })
})

describe('W09 room closes before the call is active', () => {
    test('no started, no ended', async () => {
        const harness = startPhone('phone')
        await flush()
        harness.room.emitter.emit(RoomEvent.ParticipantConnected, sip('ringing'))
        harness.room.emitter.emit(RoomEvent.Disconnected, 0)
        expect(await harness.result).toBe('room_closed')
        expect(harness.events).toEqual(['agent_ready'])
        expect(harness.settles).toEqual([])
    })

    test('a shutdown before the answer stops the wait', async () => {
        const harness = startPhone('line_check')
        await flush()
        harness.shutdown()
        expect(await harness.result).toBe('shutdown')
        expect(harness.events).toEqual(['agent_ready'])
    })

    test('a room close during the settle delay counts as closed', async () => {
        const room = fakeRoom()
        const result = awaitPhoneCallStart({
            room: room.room,
            channel: 'phone',
            connect: () => Promise.resolve(),
            postAgentReady: () => Promise.resolve(),
            onShutdown: () => undefined,
            sleep: async () => {
                room.emitter.emit(RoomEvent.Disconnected, 0)
            },
        })
        await flush()
        room.emitter.emit(RoomEvent.ParticipantConnected, sip(SIP_CALL_STATUS_ACTIVE))
        expect(await result).toBe('room_closed')
    })
})

describe('W10 control messages on the phone', () => {
    function control(acceptsControl: boolean): { attach: () => void; listeners: number; paused: boolean[] } {
        const listeners: Array<(payload: Uint8Array, participant: unknown, kind: unknown, topic: string) => void> = []
        const paused: boolean[] = []
        const options = {
            room: {
                on: (_event: string, listener: (payload: Uint8Array, participant: unknown, kind: unknown, topic: string) => void) => {
                    listeners.push(listener)
                },
            },
            session: { interrupt: () => undefined },
            publisher: { state: () => undefined, ended: () => undefined },
            tracker: { setPaused: () => undefined, waitForReports: () => Promise.resolve() },
            config: workerConfig,
            sessionId: 's',
            ctx: { shutdown: () => undefined },
            onEnded: () => undefined,
            onDetached: () => undefined,
            onPauseChanged: (value: boolean) => {
                paused.push(value)
            },
            acceptsControl,
        } as unknown as ControlHandlerOptions
        const handler = new ControlHandler(options)
        return {
            attach: () => {
                handler.attach()
                const payload = new TextEncoder().encode(JSON.stringify({ type: 'control', action: 'pause' }))
                for (const listener of listeners) {
                    listener(payload, undefined, undefined, 'voice.control')
                }
            },
            get listeners() {
                return listeners.length
            },
            paused,
        }
    }

    test('a pause message is ignored on the phone', () => {
        expect(acceptsControlMessages('phone')).toBe(false)
        const phone = control(acceptsControlMessages('phone'))
        phone.attach()
        expect(phone.listeners).toBe(0)
        expect(phone.paused).toEqual([])
    })

    test('the browser still pauses', () => {
        const browser = control(acceptsControlMessages('browser'))
        browser.attach()
        expect(browser.paused).toEqual([true])
    })
})

describe('W11 duration limit on the phone', () => {
    test('the server deadline ends the call with timeout, as in the browser path', async () => {
        globalThis.fetch = (async () => new Response('', { status: 404 })) as unknown as typeof fetch
        const ended: string[] = []
        let committed = false
        const probe = createServerDeadlineProbe({
            config: workerConfig,
            sessionId: 's',
            isPastEndBy: () => true,
            isHangupCommitted: () => committed,
            commitHangup: () => {
                committed = true
            },
            clearUserEndTimer: () => undefined,
            endAfterFarewell: () => {
                ended.push('timeout')
            },
        })
        probe(600)
        await flush()
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(ended).toEqual(['timeout'])
        expect(resolveAgentEndReason(true)).toBe('timeout')
    })
})

describe('W12 line check', () => {
    test('agent_ready, started, ended / agent_hangup; no turn, no usage', async () => {
        const harness = startPhone('line_check')
        await flush()
        harness.room.emitter.emit(RoomEvent.ParticipantConnected, sip(SIP_CALL_STATUS_ACTIVE))
        expect(await harness.result).toBe('active')
        const said: string[] = []
        const sleeps: number[] = []
        await runLineCheck({
            postStarted: async () => {
                harness.events.push('started')
            },
            sentence: LINE_CHECK_SENTENCES.en,
            say: (sentence) => {
                said.push(sentence)
                harness.events.push('speech')
                return { waitForPlayout: () => Promise.resolve(), interrupt: () => undefined }
            },
            postEnded: async () => {
                harness.events.push('ended:agent_hangup')
            },
            sleep: async (ms) => {
                sleeps.push(ms)
            },
        })
        expect(harness.events).toEqual(['agent_ready', 'started', 'speech', 'ended:agent_hangup'])
        expect(harness.events.some((event) => event === 'turn' || event === 'usage')).toBe(false)
        expect(said).toEqual([LINE_CHECK_SENTENCES.en])
        expect(sleeps).toContain(LINE_CHECK_END_DELAY_MS)
    })

    test('the end waits for the speech to finish', async () => {
        let finishSpeech: () => void = () => undefined
        const events: string[] = []
        const done = runLineCheck({
            postStarted: () => Promise.resolve(),
            sentence: LINE_CHECK_SENTENCES.en,
            say: () => ({
                waitForPlayout: () =>
                    new Promise<void>((resolve) => {
                        finishSpeech = resolve
                    }),
                interrupt: () => undefined,
            }),
            postEnded: async () => {
                events.push('ended')
            },
            sleep: (ms) => (ms === LINE_CHECK_END_DELAY_MS ? Promise.resolve() : new Promise<void>(() => undefined)),
        })
        await flush()
        expect(events).toEqual([])
        finishSpeech()
        await done
        expect(events).toEqual(['ended'])
    })
})
