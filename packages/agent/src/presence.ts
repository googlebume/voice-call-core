/**
 * A page reload takes the manager out of the room and puts them straight back under the same
 * identity. The agents runtime reads that first leave as the end of the call
 * (`RoomInputOptions.closeOnDisconnect`, on by default), so a reload used to kill the session
 * outright: the learner came back to a room whose client had already hung up, saw a call that ended
 * the moment it started, reloaded again - and got the same thing. The runtime's rule is off now, and
 * this is what replaces it: leaving opens a grace window, coming back closes it, and only a manager
 * who never returns ends the call.
 *
 * LiveKit can also deliver the *old* participant's disconnect after the reconnected one is already
 * in the room (and the same race shows up when the manager starts the next call right after the
 * previous one). Opening a grace window then would end a call that still has someone on the line,
 * so a leave is ignored whenever a STANDARD participant is still present, and the timer re-checks
 * before it fires.
 *
 * Timers are injected so the window can be tested without waiting for it.
 */

import { ParticipantKind } from '@livekit/rtc-node'

/**
 * Handed to `AgentSession.start`. The runtime's own rule closes the session on the manager's first
 * disconnect, which is what turned a page reload into a dead call; the absence window above decides
 * that instead. Kept here, next to the window it depends on, so the two cannot drift apart.
 */
export const MANAGER_RELOAD_INPUT_OPTIONS = { closeOnDisconnect: false } as const

/**
 * Only the browser counts as the manager: the agent itself and an egress recorder are participants
 * too, and their comings and goings say nothing about whether anyone is on the line.
 */
export function isManagerParticipant(participant: ParticipantLike): boolean {
    return participant.info.kind === ParticipantKind.STANDARD
}

/** The shape this module needs out of a participant, so a test does not have to build a real one. */
export interface ParticipantLike {
    identity: string
    info: { kind?: number }
    attributes?: Readonly<Record<string, string>>
}

export interface ManagerPresenceHooks {
    onLeft?: () => void
    onReturned?: () => void
    /**
     * True while a browser participant is still in the room. Used to ignore a stale disconnect
     * that arrives after a reconnect already put the manager back.
     */
    hasManager?: () => boolean
    isManager?: (participant: ParticipantLike) => boolean
}

export interface ManagerPresenceHandlers {
    onParticipantDisconnected: (participant: ParticipantLike) => void
    onParticipantConnected: (participant: ParticipantLike) => void
}

/**
 * The room handlers the window needs, built apart from the room itself so the wiring can be tested
 * without one. The job hangs them on RoomEvent.ParticipantDisconnected / ParticipantConnected.
 */
export function managerPresenceHandlers(
    presence: ManagerPresence,
    hooks: ManagerPresenceHooks = {},
): ManagerPresenceHandlers {
    const isManager = hooks.isManager ?? isManagerParticipant
    return {
        onParticipantDisconnected: (participant) => {
            if (!isManager(participant)) {
                return
            }
            if (hooks.hasManager?.()) {
                return
            }
            hooks.onLeft?.()
            presence.left()
        },
        onParticipantConnected: (participant) => {
            if (!isManager(participant) || !presence.waiting) {
                return
            }
            hooks.onReturned?.()
            presence.joined()
        },
    }
}

export interface ManagerPresenceOptions {
    graceMs: number
    /** Called once, when the manager has stayed away for the whole grace window. */
    onAbsent: () => void
    /**
     * Re-checked when the grace timer fires. A reconnect race can leave the window armed while
     * the manager is already back; ending the call then is the "session died right after start"
     * report.
     */
    isManagerPresent?: () => boolean
    setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
    clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
}

export class ManagerPresence {
    private readonly graceMs: number
    private readonly onAbsent: () => void
    private readonly isManagerPresent: (() => boolean) | undefined
    private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
    private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void
    private timer: ReturnType<typeof setTimeout> | null = null
    private stopped = false

    constructor(options: ManagerPresenceOptions) {
        this.graceMs = options.graceMs
        this.onAbsent = options.onAbsent
        this.isManagerPresent = options.isManagerPresent
        this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
        this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer))
    }

    /** True while the grace window is running - the manager is gone but may still come back. */
    get waiting(): boolean {
        return this.timer !== null
    }

    left(): void {
        if (this.stopped || this.timer !== null) {
            return
        }
        this.timer = this.setTimer(() => {
            this.timer = null
            if (this.stopped) {
                return
            }
            if (this.isManagerPresent?.()) {
                return
            }
            this.onAbsent()
        }, this.graceMs)
    }

    joined(): void {
        this.cancel()
    }

    /** The call is over for other reasons; the window must not fire after that. */
    stop(): void {
        this.stopped = true
        this.cancel()
    }

    private cancel(): void {
        if (this.timer === null) {
            return
        }
        this.clearTimer(this.timer)
        this.timer = null
    }
}
