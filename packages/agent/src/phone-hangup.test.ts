import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { ParticipantKind, RoomEvent, type Room } from '@livekit/rtc-node'
import type { WorkerConfig } from './config.js'
import { ControlHandler } from './control.js'
import { JobLifecycle } from './job-runtime.js'
import { SIP_CALL_STATUS_ACTIVE, SIP_CALL_STATUS_ATTRIBUTE } from './phone.js'
import { attachCalleeHangup } from './phone-runtime.js'
import type { ParticipantLike } from './presence.js'
import { registerShutdownRuntime } from './shutdown-runtime.js'

const workerConfig = {
    voiceOrchUrl: 'http://voice-orch.test',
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

function sip(status: string, kind: number | undefined = ParticipantKind.SIP): FakeParticipant {
    return {
        identity: 'callee',
        info: kind === undefined ? {} : { kind },
        attributes: { [SIP_CALL_STATUS_ATTRIBUTE]: status },
    }
}

interface Harness {
    room: EventEmitter
    participants: Map<string, FakeParticipant>
    ended: string[]
    shutdowns: string[]
    runShutdown: () => Promise<void>
}

function startActivePhoneCall(): Harness {
    const emitter = new EventEmitter()
    const participants = new Map<string, FakeParticipant>([['callee', sip(SIP_CALL_STATUS_ACTIVE)]])
    const room = Object.assign(emitter, { remoteParticipants: participants }) as unknown as Room
    const ended: string[] = []
    const shutdowns: string[] = []
    globalThis.fetch = mock(async (_url: string | URL | Request, init?: RequestInit) => {
        if (typeof init?.body === 'string') {
            const body = JSON.parse(init.body) as { event: string; end_reason?: string }
            if (body.event === 'ended') {
                ended.push(body.end_reason ?? '')
            }
        }
        return new Response('{}', { status: 200 })
    }) as unknown as typeof globalThis.fetch
    const lifecycle = new JobLifecycle('session-1')
    const shutdownCallbacks: Array<() => Promise<void>> = []
    const control = new ControlHandler({
        room,
        session: { interrupt: () => undefined } as never,
        publisher: { ended: () => undefined, state: () => undefined } as never,
        tracker: { setPaused: () => undefined, waitForReports: () => Promise.resolve() } as never,
        config: workerConfig,
        sessionId: 'session-1',
        ctx: {
            shutdown: (reason: string) => {
                shutdowns.push(reason)
            },
        } as never,
        onEnded: lifecycle.markEnded,
        onDetached: lifecycle.markDetached,
        acceptsControl: false,
    })
    const hangup = attachCalleeHangup({
        room,
        channel: 'phone',
        sessionId: 'session-1',
        onHangup: () => {
            control.endSession('user_hangup')
        },
    })
    registerShutdownRuntime({
        ctx: {
            addShutdownCallback: (callback: () => Promise<void>) => {
                shutdownCallbacks.push(callback)
            },
        },
        config: workerConfig,
        sessionId: 'session-1',
        endReason: 'user_hangup',
        disposeGreeting: () => undefined,
        stopResources: () => {
            hangup.stop()
        },
        isEnded: () => lifecycle.ended,
        isDetached: () => lifecycle.isDetached,
        markEnded: lifecycle.markEnded,
        publishEnded: () => undefined,
        reportUsage: () => Promise.resolve(),
        waitForEndReport: () => control.waitForEndReport(),
        timeoutMs: 200,
    })
    return {
        room: emitter,
        participants,
        ended,
        shutdowns,
        runShutdown: async () => {
            await Promise.all(shutdownCallbacks.map((callback) => callback()))
        },
    }
}

async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 20))
}

function leave(harness: Harness, participant: FakeParticipant): void {
    harness.participants.delete(participant.identity)
    harness.room.emit(RoomEvent.ParticipantDisconnected, participant)
}

describe('phone hangup after the call is active', () => {
    test('the SIP participant leaves, then the room closes and the job shuts down: one ended / user_hangup', async () => {
        const harness = startActivePhoneCall()
        await settle()
        leave(harness, sip(SIP_CALL_STATUS_ACTIVE))
        harness.room.emit(RoomEvent.Disconnected, 0)
        await harness.runShutdown()
        await settle()
        expect(harness.ended).toEqual(['user_hangup'])
        expect(harness.shutdowns).toEqual(['user_hangup'])
    })

    test('the room closes with no participant-left event: one ended / user_hangup', async () => {
        const harness = startActivePhoneCall()
        await settle()
        harness.room.emit(RoomEvent.Disconnected, 0)
        await harness.runShutdown()
        await settle()
        expect(harness.ended).toEqual(['user_hangup'])
    })

    test('the job shuts down with no room event: the shutdown posts ended / user_hangup once', async () => {
        const harness = startActivePhoneCall()
        await settle()
        await harness.runShutdown()
        await harness.runShutdown()
        await settle()
        expect(harness.ended).toEqual(['user_hangup'])
        expect(harness.shutdowns).toEqual([])
    })

    test('sip.callStatus turns hangup while the participant is still listed: one ended / user_hangup', async () => {
        const harness = startActivePhoneCall()
        await settle()
        harness.room.emit(RoomEvent.ParticipantAttributesChanged, { [SIP_CALL_STATUS_ATTRIBUTE]: 'hangup' }, sip('hangup'))
        leave(harness, sip('hangup'))
        await settle()
        expect(harness.ended).toEqual(['user_hangup'])
    })

    test('a disconnect event without the participant kind still matches the known callee', async () => {
        const harness = startActivePhoneCall()
        await settle()
        leave(harness, sip(SIP_CALL_STATUS_ACTIVE, undefined))
        await settle()
        expect(harness.ended).toEqual(['user_hangup'])
    })

    test('an egress participant leaving keeps the call', async () => {
        const harness = startActivePhoneCall()
        await settle()
        harness.room.emit(RoomEvent.ParticipantDisconnected, {
            identity: 'EG_recorder',
            info: { kind: ParticipantKind.EGRESS },
            attributes: {},
        })
        await settle()
        expect(harness.ended).toEqual([])
    })
})
