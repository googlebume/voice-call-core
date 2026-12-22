import { afterEach, describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { ParticipantKind, RoomEvent, type Room } from '@livekit/rtc-node'
import type { WorkerConfig } from './config.js'
import { decideInbound, describeArrival, waitForCaller } from './inbound.js'
import { parseInboundLine } from './job-runtime.js'
import { requestPhoneOpening } from './phone.js'
import { awaitPhoneCallStart } from './phone-runtime.js'
import type { ParticipantLike } from './presence.js'
import { parseAgentConfig } from './session-config.js'

function caller(status = 'ringing'): ParticipantLike {
    return {
        identity: 'sip_1',
        info: { kind: ParticipantKind.SIP },
        attributes: { 'sip.callStatus': status, 'sip.phoneNumber': '+380501112233', 'sip.trunkPhoneNumber': '+380440000001', 'sip.callID': 'SCL_1' },
    }
}

function fakeRoom(...present: ParticipantLike[]): { room: Room; emitter: EventEmitter } {
    const emitter = new EventEmitter()
    const room = Object.assign(emitter, { remoteParticipants: new Map(present.map((item) => [item.identity, item])) })
    return { room: room as unknown as Room, emitter }
}

const arrival = describeArrival('office', 'call-inbound_1', caller())
const config = { coreUrl: 'http://core.test', internalToken: 'token' } as WorkerConfig
const realFetch = globalThis.fetch
const noWait = (): Promise<void> => Promise.resolve()

function answerWith(...answers: (Response | Error)[]): { bodies: unknown[] } {
    const bodies: unknown[] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)))
        const next = answers.shift()
        if (next === undefined || next instanceof Error) {
            throw next ?? new Error('unexpected request')
        }
        return next
    }) as unknown as typeof fetch
    return { bodies }
}

afterEach(() => {
    globalThis.fetch = realFetch
})

describe('inbound job', () => {
    test('the metadata names the line; an outbound job is not taken for an inbound one', () => {
        expect(parseInboundLine('{"inbound_line_id":"office"}')).toBe('office')
        for (const raw of ['{"session_id":"s","model":"m"}', '', 'null', '{"inbound_line_id":""}']) {
            expect(parseInboundLine(raw)).toBeNull()
        }
    })

    test('waits for the caller, and gives up on one who has hung up or never came', async () => {
        const late = fakeRoom()
        const waiting = waitForCaller(late.room)
        late.emitter.emit(RoomEvent.ParticipantConnected, { identity: 'a', info: { kind: ParticipantKind.AGENT } })
        late.emitter.emit(RoomEvent.ParticipantConnected, caller())
        expect((await waiting)?.identity).toBe('sip_1')
        expect(late.emitter.listenerCount(RoomEvent.ParticipantConnected)).toBe(0)
        expect(await waitForCaller(fakeRoom(caller('hangup')).room)).toBeNull()
        expect(await waitForCaller(fakeRoom().room, 5)).toBeNull()
    })
})

describe('the decision of the server', () => {
    test('accepted, with everything known about the call', async () => {
        const { bodies } = answerWith(Response.json({ accepted: true, session_id: 's1' }))
        expect(await decideInbound(config, arrival, noWait)).toBe('s1')
        expect(bodies).toEqual([
            { line_id: 'office', room: 'call-inbound_1', participant_identity: 'sip_1', from: '+380501112233', to: '+380440000001', sip_call_id: 'SCL_1' },
        ])
    })

    test('an outage is tried again, a refusal is not', async () => {
        const retried = answerWith(new Error('refused'), new Response('', { status: 503 }), Response.json({ accepted: true, session_id: 's1' }))
        expect(await decideInbound(config, arrival, noWait)).toBe('s1')
        expect(retried.bodies).toHaveLength(3)
        const refused = answerWith(Response.json({ accepted: false, reason: 'lines_busy' }))
        expect(await decideInbound(config, arrival, noWait)).toBeNull()
        expect(refused.bodies).toHaveLength(1)
        const unknown = answerWith(new Response('', { status: 404 }))
        expect(await decideInbound(config, arrival, noWait)).toBeNull()
        expect(unknown.bodies).toHaveLength(1)
        const down = answerWith(...Array.from({ length: 9 }, () => new Error('down')))
        expect(await decideInbound(config, arrival, noWait)).toBeNull()
        expect(down.bodies).toHaveLength(4)
    })

    test('a backend of the host decides itself, and without the method it takes no calls', async () => {
        const backend = { fetchConfig: async () => ({}), sendEvent: async () => undefined }
        expect(await decideInbound({ ...config, backend }, arrival)).toBeNull()
        expect(await decideInbound({ ...config, backend: { ...backend, acceptInbound: async (call) => call.from } }, arrival)).toBe('+380501112233')
    })
})

describe('ringing', () => {
    const start = (room: Room, inbound: boolean): Promise<string> =>
        awaitPhoneCallStart({
            room,
            channel: 'phone',
            inbound,
            connect: noWait,
            postAgentReady: noWait,
            onShutdown: () => undefined,
            sleep: noWait,
        })

    test('the caller hangs up before the answer', async () => {
        const left = fakeRoom(caller())
        const first = start(left.room, true)
        await new Promise((resolve) => setTimeout(resolve, 1))
        left.emitter.emit(RoomEvent.ParticipantDisconnected, caller())
        expect(await first).toBe('caller_left')
        expect(left.emitter.listenerCount(RoomEvent.ParticipantDisconnected)).toBe(0)

        const hung = fakeRoom(caller())
        const second = start(hung.room, true)
        await new Promise((resolve) => setTimeout(resolve, 1))
        hung.emitter.emit(RoomEvent.ParticipantAttributesChanged, {}, caller('hangup'))
        expect(await second).toBe('caller_left')
        expect(await start(fakeRoom().room, true)).toBe('caller_left')
    })

    test('the answer starts the call', async () => {
        const ringing = fakeRoom(caller())
        const result = start(ringing.room, true)
        await new Promise((resolve) => setTimeout(resolve, 1))
        ringing.emitter.emit(RoomEvent.ParticipantAttributesChanged, {}, caller('active'))
        expect(await result).toBe('active')
    })
})

test('an agent that was called does not explain why it calls', () => {
    const base = { system_prompt: 'prompt', greeting_mode: 'agent_first', channel: 'phone' }
    expect(parseAgentConfig(base, 's').direction).toBe('outbound')
    const { direction } = parseAgentConfig({ ...base, call_direction: 'inbound' }, 's')
    const texts: string[] = []
    const prompt = ((text: string) => {
        texts.push(text)
        return {}
    }) as unknown as Parameters<typeof requestPhoneOpening>[0]
    requestPhoneOpening(prompt, undefined, direction)
    requestPhoneOpening(prompt)
    expect(texts[0]).toContain('has just called you')
    expect(texts[1]).toContain('placed this call yourself')
})
