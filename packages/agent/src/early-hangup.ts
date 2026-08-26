/**
 * The client decides when the call is over - deal, refusal, or timeout, its call - and the only
 * thing standing between that decision and the actual hangup is this floor. It used to be a
 * platform-wide four-minute minimum meant to keep every training call a meaningful exercise, but
 * that fought the client's own judgment: an explicit "let's end this" or a manager's own
 * misconduct could still cost the model several forced turns it had already decided not to have.
 * Now there is only a hard, few-seconds floor: ending inside the first handful of seconds reads
 * as the session glitching, not as a deliberate choice, no matter who or what is asking, so this
 * alone answers to nothing and applies unconditionally. Anything past it is honoured at once.
 */

export type HangupDecision =
    /** Hang up now. */
    | { kind: 'commit' }
    /** Too early - keep the call alive and hand this instruction to the client. */
    | { kind: 'defer'; attempt: number; instruction: string }

/** What a hangup requester learns about its request, so it can steer the model accordingly. */
export type HangupRequest = 'committed' | 'deferred'

/**
 * No hangup is honoured before this many seconds - not even one the manager is already asking
 * for. Ending inside the first handful of seconds reads as the session glitching, not as a
 * deliberate choice, no matter which side made it, so this floor answers to nothing.
 */
export const HARD_FLOOR_SECONDS = 12

/**
 * Escalating, because the client keeps its own reasons: the first refusal only says "not yet", the
 * last one admits the call has to hold and tells it to work with what the manager gives it. Never
 * phrased as a rule from outside the fiction - the client must not start explaining to the manager
 * that it is "not allowed" to hang up.
 */
const CARRY_ON_INSTRUCTIONS: readonly string[] = [
    'Дзвінок ще не завершено - розмова триває. Ти поклав слухавку зарано: менеджер щойно почав, ' +
        'і ти сам ще не почув, що саме тобі пропонують. Залишайся в ролі й веди розмову далі: ' +
        'дотисни своє питання по суті, коротко і без прощання.',
    'Розмова все ще триває - завершувати рано. Не прощайся вдруге і не повторюй попередню репліку: ' +
        'візьми те, що менеджер сказав останнім, і зажадай конкретики - що саме входить, скільки ' +
        'це коштує, що буде далі.',
    'Дзвінок продовжується. Прощання поки скасовується: дай менеджеру ще один шанс відповісти по ' +
        'суті - постав одне пряме питання у своїй ролі й дочекайся відповіді.',
]

export function carryOnInstruction(attempt: number): string {
    const index = Math.min(Math.max(attempt, 1), CARRY_ON_INSTRUCTIONS.length) - 1
    return CARRY_ON_INSTRUCTIONS[index] ?? CARRY_ON_INSTRUCTIONS[0]!
}

export class HangupFloor {
    private deferrals = 0

    /** How many times a hangup has been turned down so far. */
    get deferredCount(): number {
        return this.deferrals
    }

    request(elapsedSeconds: number): HangupDecision {
        if (elapsedSeconds >= HARD_FLOOR_SECONDS) {
            return { kind: 'commit' }
        }
        this.deferrals += 1
        return {
            kind: 'defer',
            attempt: this.deferrals,
            instruction: carryOnInstruction(this.deferrals),
        }
    }
}
