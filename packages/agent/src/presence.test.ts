import { describe, expect, mock, test } from 'bun:test'
import {
    MANAGER_RELOAD_INPUT_OPTIONS,
    ManagerPresence,
    isManagerParticipant,
    managerPresenceHandlers,
} from './presence.js'

interface FakeClock {
    setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
    clearTimer: (timer: ReturnType<typeof setTimeout>) => void
    /** Fires every timer still pending, in the order they were set. */
    run: () => void
    pending: () => number
}

function fakeClock(): FakeClock {
    const timers = new Map<number, () => void>()
    let nextId = 1
    return {
        setTimer: (fn) => {
            const id = nextId
            nextId += 1
            timers.set(id, fn)
            return id as unknown as ReturnType<typeof setTimeout>
        },
        clearTimer: (timer) => {
            timers.delete(timer as unknown as number)
        },
        run: () => {
            const pending = Array.from(timers.entries())
            timers.clear()
            for (const [, fn] of pending) {
                fn()
            }
        },
        pending: () => timers.size,
    }
}

describe('ManagerPresence', () => {
    // The whole point: a page reload leaves and re-joins, and the call has to survive it.
    test('a manager who comes back inside the window keeps the call', () => {
        const clock = fakeClock()
        const onAbsent = mock()
        const presence = new ManagerPresence({ graceMs: 25_000, onAbsent, ...clock })

        presence.left()
        expect(presence.waiting).toBe(true)
        presence.joined()
        clock.run()

        expect(onAbsent).not.toHaveBeenCalled()
        expect(presence.waiting).toBe(false)
    })

    test('a manager who never comes back ends the call', () => {
        const clock = fakeClock()
        const onAbsent = mock()
        const presence = new ManagerPresence({ graceMs: 25_000, onAbsent, ...clock })

        presence.left()
        clock.run()

        expect(onAbsent).toHaveBeenCalledTimes(1)
        expect(presence.waiting).toBe(false)
    })

    // LiveKit can report the old participant's departure after the new one has joined, and a second
    // window opened behind the first would end a call that has someone on the line.
    test('a second leave while already waiting does not open a second window', () => {
        const clock = fakeClock()
        const onAbsent = mock()
        const presence = new ManagerPresence({ graceMs: 25_000, onAbsent, ...clock })

        presence.left()
        presence.left()

        expect(clock.pending()).toBe(1)
    })

    // The grace timer can fire after a reconnect has already put the manager back - ending then
    // is the "call died right after I joined" report, especially when sessions are restarted fast.
    test('a grace timer that fires while the manager is already back does nothing', () => {
        const clock = fakeClock()
        const onAbsent = mock()
        let present = false
        const presence = new ManagerPresence({
            graceMs: 25_000,
            onAbsent,
            isManagerPresent: () => present,
            ...clock,
        })

        presence.left()
        present = true
        clock.run()

        expect(onAbsent).not.toHaveBeenCalled()
    })

    test('a call that ended for other reasons is not ended again', () => {
        const clock = fakeClock()
        const onAbsent = mock()
        const presence = new ManagerPresence({ graceMs: 25_000, onAbsent, ...clock })

        presence.left()
        presence.stop()
        clock.run()

        expect(onAbsent).not.toHaveBeenCalled()
    })

    test('a leave after the call ended is ignored', () => {
        const clock = fakeClock()
        const onAbsent = mock()
        const presence = new ManagerPresence({ graceMs: 25_000, onAbsent, ...clock })

        presence.stop()
        presence.left()
        clock.run()

        expect(onAbsent).not.toHaveBeenCalled()
        expect(presence.waiting).toBe(false)
    })
})

// Kinds as LiveKit numbers them: STANDARD is the browser, AGENT is the client itself, EGRESS is the
// recorder. Only the first one says anything about whether a human is on the line.
const STANDARD = { identity: 'mgr-abc-def', info: { kind: 0 } }
const AGENT = { identity: 'agent-AJ_x', info: { kind: 4 } }
const EGRESS = { identity: 'EG_x', info: { kind: 3 } }

describe('isManagerParticipant', () => {
    test('only the browser counts', () => {
        expect(isManagerParticipant(STANDARD)).toBe(true)
        expect(isManagerParticipant(AGENT)).toBe(false)
        expect(isManagerParticipant(EGRESS)).toBe(false)
    })
})

describe('managerPresenceHandlers', () => {
    function setup(): {
        handlers: ReturnType<typeof managerPresenceHandlers>
        clock: FakeClock
        onAbsent: ReturnType<typeof mock>
    } {
        const clock = fakeClock()
        const onAbsent = mock()
        const presence = new ManagerPresence({ graceMs: 25_000, onAbsent, ...clock })
        return { handlers: managerPresenceHandlers(presence), clock, onAbsent }
    }

    test('a reload - leave then re-join - keeps the call', () => {
        const { handlers, clock, onAbsent } = setup()

        handlers.onParticipantDisconnected(STANDARD)
        handlers.onParticipantConnected(STANDARD)
        clock.run()

        expect(onAbsent).not.toHaveBeenCalled()
    })

    test('the manager closing the tab ends the call', () => {
        const { handlers, clock, onAbsent } = setup()

        handlers.onParticipantDisconnected(STANDARD)
        clock.run()

        expect(onAbsent).toHaveBeenCalledTimes(1)
    })

    // Reconnect / rapid re-start: the old participant's disconnect arrives after the new one is
    // already in remoteParticipants. Opening a grace window then ends a live call.
    test('a stale disconnect is ignored when a manager is already in the room', () => {
        const clock = fakeClock()
        const onAbsent = mock()
        const presence = new ManagerPresence({ graceMs: 25_000, onAbsent, ...clock })
        const handlers = managerPresenceHandlers(presence, { hasManager: () => true })

        handlers.onParticipantDisconnected(STANDARD)
        clock.run()

        expect(onAbsent).not.toHaveBeenCalled()
        expect(presence.waiting).toBe(false)
    })

    // The agent leaves the room at the end of every call, and the recorder comes and goes with
    // egress. Neither may open an absence window over a manager who is still there.
    test('the agent and the recorder leaving change nothing', () => {
        const { handlers, clock, onAbsent } = setup()

        handlers.onParticipantDisconnected(AGENT)
        handlers.onParticipantDisconnected(EGRESS)
        clock.run()

        expect(onAbsent).not.toHaveBeenCalled()
    })
})

describe('MANAGER_RELOAD_INPUT_OPTIONS', () => {
    // The runtime's default closes the session on the manager's first disconnect, which made every
    // page reload end the call. The absence window is what decides that now.
    test('leaves the runtime out of the disconnect decision', () => {
        expect(MANAGER_RELOAD_INPUT_OPTIONS.closeOnDisconnect).toBe(false)
    })
})
