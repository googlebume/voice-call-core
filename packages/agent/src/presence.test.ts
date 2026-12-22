import { describe, expect, mock, test } from 'bun:test'
import {
    USER_RELOAD_INPUT_OPTIONS,
    UserPresence,
    isUserParticipant,
    userPresenceHandlers,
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

describe('UserPresence', () => {
    // The whole point: a page reload leaves and re-joins, and the call has to survive it.
    test('a user who comes back inside the window keeps the call', () => {
        const clock = fakeClock()
        const onAbsent = mock()
        const presence = new UserPresence({ graceMs: 25_000, onAbsent, ...clock })

        presence.left()
        expect(presence.waiting).toBe(true)
        presence.joined()
        clock.run()

        expect(onAbsent).not.toHaveBeenCalled()
        expect(presence.waiting).toBe(false)
    })

    test('a user who never comes back ends the call', () => {
        const clock = fakeClock()
        const onAbsent = mock()
        const presence = new UserPresence({ graceMs: 25_000, onAbsent, ...clock })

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
        const presence = new UserPresence({ graceMs: 25_000, onAbsent, ...clock })

        presence.left()
        presence.left()

        expect(clock.pending()).toBe(1)
    })

    // The grace timer can fire after a reconnect has already put the user back - ending then
    // is the "call died right after I joined" report, especially when sessions are restarted fast.
    test('a grace timer that fires while the user is already back does nothing', () => {
        const clock = fakeClock()
        const onAbsent = mock()
        let present = false
        const presence = new UserPresence({
            graceMs: 25_000,
            onAbsent,
            isUserPresent: () => present,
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
        const presence = new UserPresence({ graceMs: 25_000, onAbsent, ...clock })

        presence.left()
        presence.stop()
        clock.run()

        expect(onAbsent).not.toHaveBeenCalled()
    })

    test('a leave after the call ended is ignored', () => {
        const clock = fakeClock()
        const onAbsent = mock()
        const presence = new UserPresence({ graceMs: 25_000, onAbsent, ...clock })

        presence.stop()
        presence.left()
        clock.run()

        expect(onAbsent).not.toHaveBeenCalled()
        expect(presence.waiting).toBe(false)
    })
})

// Kinds as LiveKit numbers them: STANDARD is the browser, AGENT is the agent itself, EGRESS is the
// recorder. Only the first one says anything about whether a human is on the line.
const STANDARD = { identity: 'mgr-abc-def', info: { kind: 0 } }
const AGENT = { identity: 'agent-AJ_x', info: { kind: 4 } }
const EGRESS = { identity: 'EG_x', info: { kind: 3 } }

describe('isUserParticipant', () => {
    test('only the browser counts', () => {
        expect(isUserParticipant(STANDARD)).toBe(true)
        expect(isUserParticipant(AGENT)).toBe(false)
        expect(isUserParticipant(EGRESS)).toBe(false)
    })
})

describe('userPresenceHandlers', () => {
    function setup(): {
        handlers: ReturnType<typeof userPresenceHandlers>
        clock: FakeClock
        onAbsent: ReturnType<typeof mock>
    } {
        const clock = fakeClock()
        const onAbsent = mock()
        const presence = new UserPresence({ graceMs: 25_000, onAbsent, ...clock })
        return { handlers: userPresenceHandlers(presence), clock, onAbsent }
    }

    test('a reload - leave then re-join - keeps the call', () => {
        const { handlers, clock, onAbsent } = setup()

        handlers.onParticipantDisconnected(STANDARD)
        handlers.onParticipantConnected(STANDARD)
        clock.run()

        expect(onAbsent).not.toHaveBeenCalled()
    })

    test('the user closing the tab ends the call', () => {
        const { handlers, clock, onAbsent } = setup()

        handlers.onParticipantDisconnected(STANDARD)
        clock.run()

        expect(onAbsent).toHaveBeenCalledTimes(1)
    })

    // Reconnect / rapid re-start: the old participant's disconnect arrives after the new one is
    // already in remoteParticipants. Opening a grace window then ends a live call.
    test('a stale disconnect is ignored when a user is already in the room', () => {
        const clock = fakeClock()
        const onAbsent = mock()
        const presence = new UserPresence({ graceMs: 25_000, onAbsent, ...clock })
        const handlers = userPresenceHandlers(presence, { hasUser: () => true })

        handlers.onParticipantDisconnected(STANDARD)
        clock.run()

        expect(onAbsent).not.toHaveBeenCalled()
        expect(presence.waiting).toBe(false)
    })

    // The agent leaves the room at the end of every call, and the recorder comes and goes with
    // egress. Neither may open an absence window over a user who is still there.
    test('the agent and the recorder leaving change nothing', () => {
        const { handlers, clock, onAbsent } = setup()

        handlers.onParticipantDisconnected(AGENT)
        handlers.onParticipantDisconnected(EGRESS)
        clock.run()

        expect(onAbsent).not.toHaveBeenCalled()
    })
})

describe('USER_RELOAD_INPUT_OPTIONS', () => {
    // The runtime's default closes the session on the user's first disconnect, which made every
    // page reload end the call. The absence window is what decides that now.
    test('leaves the runtime out of the disconnect decision', () => {
        expect(USER_RELOAD_INPUT_OPTIONS.closeOnDisconnect).toBe(false)
    })
})
