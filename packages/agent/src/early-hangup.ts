/**
 * The client decides when the call is over, and the worker used to obey that decision whenever it
 * arrived - including forty seconds in, on a manager who had barely finished introducing himself.
 * The prompt promises the opposite ("не обривай розмову раніше ніж за чотири хвилини, якщо менеджер
 * не грубіянив і не зник"), and nothing enforced it: the explicit hangup paths - the `end_call` tool
 * and the legacy [END_CALL] marker - went straight to the shutdown. Only the farewell *heuristic*
 * checked the clock. A training call that dies in its first minute is not an exercise; the learner
 * reads it as "the session ended itself right after the start", and the least patient personas
 * ("Не на часі", "Дорого") hit it most often, because ending the call early is what they are for.
 *
 * The floor lives here as a pure state machine over elapsed seconds: below it a hangup is deferred
 * and the client is told to carry on, above it every hangup is honoured at once. Deferrals are
 * capped, so a client with genuinely nothing left to say is not trapped in the call forever.
 */

export type HangupDecision =
    /** Hang up now. */
    | { kind: 'commit' }
    /** Too early - keep the call alive and hand this instruction to the client. */
    | { kind: 'defer'; attempt: number; instruction: string }

/** What a hangup requester learns about its request, so it can steer the model accordingly. */
export type HangupRequest = 'committed' | 'deferred'

const DEFAULT_MAX_DEFERRALS = 3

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

/**
 * The floor a course call gets is its own planned length when that is shorter than the platform's
 * soft minimum: a five-minute step must be allowed to end inside five minutes, and holding it open
 * for the free-training minimum would outlive the exercise itself.
 */
export function hangupFloorSeconds(softMinSeconds: number, wrapUpAfterSeconds: number): number {
    if (softMinSeconds <= 0) {
        return 0
    }
    if (wrapUpAfterSeconds > 0) {
        return Math.min(softMinSeconds, wrapUpAfterSeconds)
    }
    return softMinSeconds
}

export class HangupFloor {
    private readonly floorSeconds: number
    private readonly maxDeferrals: number
    private deferrals = 0

    constructor(floorSeconds: number, maxDeferrals: number = DEFAULT_MAX_DEFERRALS) {
        this.floorSeconds = floorSeconds
        this.maxDeferrals = maxDeferrals
    }

    /** How many times a hangup has been turned down so far. */
    get deferredCount(): number {
        return this.deferrals
    }

    /**
     * @param managerWantsEnd when the manager asked to stop (goodbye / "давай закінчимо"), the
     * floor stands aside: holding the client on the line after that is what produced the
     * hallucinated second pitch.
     */
    request(elapsedSeconds: number, managerWantsEnd = false): HangupDecision {
        if (managerWantsEnd || this.floorSeconds <= 0 || elapsedSeconds >= this.floorSeconds) {
            return { kind: 'commit' }
        }
        if (this.deferrals >= this.maxDeferrals) {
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
