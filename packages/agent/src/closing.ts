/**
 * A course voice step used to be cut off the moment its planned time ran out - mid-sentence, with
 * no ending. The call now stays open past that point and the client is the one who has to land it:
 * it starts steering to a close, and if the manager has gone quiet it speaks first rather than
 * waiting to be asked. The hard stop only exists so a client that never closes cannot hold the
 * room forever.
 *
 * This module owns the decision, not the plumbing: it is a pure state machine over elapsed
 * seconds, so the escalation can be tested without timers, a room, or a model.
 */

export type ClosingPhase = 'open' | 'closing' | 'expired'

export type ClosingAction =
    /** Nothing to do at this tick. */
    | { kind: 'none' }
    /** Tell the client to start landing the call; speak now if the line is quiet. */
    | { kind: 'wrap_up'; attempt: number }
    /** The grace window is spent - end the call. */
    | { kind: 'hard_stop' }

export interface ClosingPolicy {
    /** When the client must start closing. Zero disables the whole regime (free training). */
    wrapUpAfterSeconds: number
    /** Absolute ceiling; the call is ended here no matter what. */
    hardStopSeconds: number
    /** How often to repeat the closing push while the call is still going. */
    escalateEverySeconds?: number
}

const DEFAULT_ESCALATE_EVERY_SECONDS = 30

export class ClosingSupervisor {
    private readonly wrapUpAfterSeconds: number
    private readonly hardStopSeconds: number
    private readonly escalateEverySeconds: number
    private attempts = 0
    private lastPushAtSeconds: number | null = null
    private stopped = false

    constructor(policy: ClosingPolicy) {
        this.wrapUpAfterSeconds = policy.wrapUpAfterSeconds
        this.hardStopSeconds = policy.hardStopSeconds
        this.escalateEverySeconds = policy.escalateEverySeconds ?? DEFAULT_ESCALATE_EVERY_SECONDS
    }

    get phase(): ClosingPhase {
        if (this.stopped) {
            return 'expired'
        }
        return this.attempts > 0 ? 'closing' : 'open'
    }

    /** True once the call is past its planned length - the point where overtime starts. */
    isOvertime(elapsedSeconds: number): boolean {
        return this.wrapUpAfterSeconds > 0 && elapsedSeconds >= this.wrapUpAfterSeconds
    }

    check(elapsedSeconds: number): ClosingAction {
        if (this.stopped) {
            return { kind: 'none' }
        }
        if (this.hardStopSeconds > 0 && elapsedSeconds >= this.hardStopSeconds) {
            this.stopped = true
            return { kind: 'hard_stop' }
        }
        if (this.wrapUpAfterSeconds <= 0 || elapsedSeconds < this.wrapUpAfterSeconds) {
            return { kind: 'none' }
        }
        if (
            this.lastPushAtSeconds !== null &&
            elapsedSeconds - this.lastPushAtSeconds < this.escalateEverySeconds
        ) {
            return { kind: 'none' }
        }

        this.lastPushAtSeconds = elapsedSeconds
        this.attempts += 1
        return { kind: 'wrap_up', attempt: this.attempts }
    }
}

/**
 * What the client is told when the planned time is spent. Two things matter here. First, the call
 * has to be *landed*, not dropped: whatever is still open gets collected before the goodbye, so
 * the manager and the client actually finish the conversation. Second, the reason for leaving is
 * the client's own to invent - a person says "I have another call", not "you failed to give me
 * enough facts". Options, never a script: a fixed line would sound identical in every session.
 */
const WRAP_UP_INSTRUCTIONS: readonly string[] = [
    'Відведений на цю розмову час вичерпано. Почни завершувати, але НЕ завершуй дзвінок цією ' +
        'реплікою: спитай, що менеджер не встиг сказати, і дай йому відповісти. Якщо менеджер ' +
        'молчить - говори першим.',
    'Час вичерпано вже давно. Скажи, що тобі треба йти, і назви свою побутову причину - придумай ' +
        'її сам і щоразу іншу (інший дзвінок, кличуть у справах, нарада, кінець робочого дня, ' +
        'треба порадитися зі своїми). Причина - твоя людська обставина, а не докір менеджеру: ' +
        'ніколи не кажи, що завершуєш через брак фактів чи слабкі аргументи. Попроси підсумувати ' +
        'домовлене одним реченням і дочекайся відповіді - дзвінок ще не завершуй.',
    'Тепер завершуй: домовляй прощання своїми словами, тримаючись причини, яку вже назвав, і аж ' +
        'після того, як вимовив останню репліку до кінця, заверши дзвінок.',
]

export function wrapUpInstruction(attempt: number): string {
    const index = Math.min(Math.max(attempt, 1), WRAP_UP_INSTRUCTIONS.length) - 1
    return WRAP_UP_INSTRUCTIONS[index] ?? WRAP_UP_INSTRUCTIONS[0]!
}
