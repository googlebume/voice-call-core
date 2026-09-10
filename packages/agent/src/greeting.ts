/**
 * The agent is dispatched by the manager's own join, so it usually finds them already in
 * the room - but not always. A reconnecting browser, a slow subscribe or a re-issued token
 * all leave a window where the greeting would be published into a room nobody is listening
 * to, and the call then looks like a silent client waiting for the manager to speak first.
 */

export type GreetingOutcome = 'greeted' | 'timeout' | 'error'

export interface GreetOnManagerJoinDeps {
    /** Resolves once the manager's participant is in the room. */
    waitForManager: () => Promise<unknown>
    greet: () => void
    timeoutMs: number
    /** Give the browser time to subscribe to the newly published audio track. */
    settleMs?: number
    /** Injected so the wait is testable without real timers. */
    sleep?: (ms: number) => Promise<void>
    onOutcome?: (outcome: GreetingOutcome) => void
}

const TIMED_OUT = Symbol('timed-out')

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms)
    })
}

/**
 * Greets as soon as the manager is present. Waiting is best effort only: if the wait fails
 * or runs out, the greeting still goes out, because a late greeting beats a mute client.
 */
export async function greetOnManagerJoin(deps: GreetOnManagerJoinDeps): Promise<GreetingOutcome> {
    const sleep = deps.sleep ?? defaultSleep
    let outcome: GreetingOutcome

    try {
        const arrived = await Promise.race([
            deps.waitForManager(),
            sleep(deps.timeoutMs).then(() => TIMED_OUT),
        ])
        outcome = arrived === TIMED_OUT ? 'timeout' : 'greeted'
    } catch {
        outcome = 'error'
    }

    deps.onOutcome?.(outcome)
    if ((deps.settleMs ?? 0) > 0) {
        await sleep(deps.settleMs as number)
    }
    deps.greet()
    return outcome
}
