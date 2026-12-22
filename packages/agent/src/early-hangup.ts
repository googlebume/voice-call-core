import { ASSISTANT_CARRY_ON, resolvePrompt, type SessionProfile } from './prompts.js'
import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'

/**
 * The agent decides when the call is over - success, refusal, or timeout, its call - and the only
 * thing standing between that decision and the actual hangup is this floor. It used to be a
 * platform-wide four-minute minimum meant to keep every call meaningful, but
 * that fought the agent's own judgment: an explicit "let's end this" or a user's own
 * misconduct could still cost the model several forced turns it had already decided not to have.
 * Now there is only a hard, few-seconds floor: ending inside the first handful of seconds reads
 * as the session glitching, not as a deliberate choice, no matter who or what is asking, so this
 * alone answers to nothing and applies unconditionally. Anything past it is honoured at once.
 */

export type HangupDecision =
    /** Hang up now. */
    | { kind: 'commit' }
    /** Too early - keep the call alive and hand this instruction to the agent. */
    | { kind: 'defer'; attempt: number; instruction: string }

/** What a hangup requester learns about its request, so it can steer the model accordingly. */
export type HangupRequest = 'committed' | 'deferred'

/**
 * No hangup is honoured before this many seconds - not even one the user is already asking
 * for. Ending inside the first handful of seconds reads as the session glitching, not as a
 * deliberate choice, no matter which side made it, so this floor answers to nothing.
 */
export const HARD_FLOOR_SECONDS = 12

/**
 * Escalating, because the agent keeps its own reasons: the first refusal only says "not yet", the
 * last one admits the call has to hold and tells it to work with what the user gives it. Never
 * phrased as a rule from outside the fiction - the agent must not start explaining to the user
 * that it is "not allowed" to hang up.
 */
export const CARRY_ON_INSTRUCTIONS: Record<AgentLocale, readonly string[]> = {
    uk: [
        'Дзвінок ще не завершено - розмова триває. Ти поклав слухавку зарано: співрозмовник щойно почав, ' +
            'і ти сам ще не почув, що саме тобі пропонують. Залишайся в ролі й веди розмову далі: ' +
            'дотисни своє питання по суті, коротко і без прощання.',
        'Розмова все ще триває - завершувати рано. Не прощайся вдруге і не повторюй попередню репліку: ' +
            'візьми те, що співрозмовник сказав останнім, і зажадай конкретики - що саме входить, скільки ' +
            'це коштує, що буде далі.',
        'Дзвінок продовжується. Прощання поки скасовується: дай співрозмовнику ще один шанс відповісти по ' +
            'суті - постав одне пряме питання у своїй ролі й дочекайся відповіді.',
    ],
    en: [
        'The call is not over yet - the conversation continues. You hung up too early: the other person has ' +
            'just started, and you yourself have not yet heard what is being offered. Stay in character ' +
            'and keep the conversation going: push your essential question, briefly and without saying goodbye.',
        'The conversation is still ongoing - it is too early to end. Do not say goodbye a second time and ' +
            'do not repeat your previous remark: take what the other person said last and demand specifics - what ' +
            'exactly is included, how much it costs, what happens next.',
        'The call continues. Goodbye is canceled for now: give the other person one more chance to answer ' +
            'substantively - ask one direct question in your role and wait for the reply.',
    ],
    fr: [
        'L’appel n’est pas encore terminé - la conversation continue. Tu as raccroché trop tôt : l’interlocuteur ' +
            'vient de commencer et tu n’as pas encore entendu ce qui t’est proposé. Reste dans ton rôle et ' +
            'poursuis la conversation : insiste sur ta question de fond, brièvement et sans dire au revoir.',
        'La conversation se poursuit toujours - il est trop tôt pour terminer. Ne dis pas au revoir une deuxième ' +
            'fois et ne répète pas ta réplique précédente : prends ce que l’interlocuteur a dit en dernier et exige ' +
            'des précisions - qu’est-ce qui est inclus exactement, combien cela coûte, que se passe-t-il ensuite.',
        'L’appel continue. Les adieux sont annulés pour le moment : donne à l’interlocuteur une chance de plus de ' +
            'répondre sur le fond - pose une question directe dans ton rôle et attends la réponse.',
    ],
    de: [
        'Das Telefonat ist noch nicht beendet - das Gespräch läuft weiter. Du hast zu früh aufgelegt: Der Gesprächspartner ' +
            'hat gerade erst angefangen und du hast selbst noch nicht gehört, was dir angeboten wird. Bleibe in ' +
            'deiner Rolle und führe das Gespräch weiter: Bring deine Kernfrage vor, kurz und ohne Abschied.',
        'Das Gespräch läuft immer noch - es ist zu früh zum Beenden. Verabschiede dich nicht ein zweites Mal und ' +
            'wiederhole nicht deine vorherige Äußerung: Nimm das, was der Gesprächspartner zuletzt gesagt hat, und fordere ' +
            'Konkretes - was genau enthalten ist, was es kostet, wie es weitergeht.',
        'Das Telefonat geht weiter. Der Abschied ist vorerst abgesagt: Gib dem Gesprächspartner noch eine Chance, in der ' +
            'Sache zu antworten - stelle eine direkte Frage in deiner Rolle und warte auf die Antwort.',
    ],
    it: [
        'La chiamata non è ancora terminata - la conversazione continua. Hai riattaccato troppo presto: l’interlocutore ' +
            'ha appena iniziato e tu stesso non hai ancora sentito cosa ti viene offerto. Rimani nel personaggio e ' +
            'porta avanti la conversazione: insisti sulla tua domanda fondamentale, brevemente e senza salutare.',
        'La conversazione è ancora in corso - è troppo presto per chiudere. Non salutare una seconda volta e ' +
            'non ripetere la battuta precedente: prendi ciò che l’interlocutore ha detto per ultimo ed esigi dettagli ' +
            'concreti - cosa è incluso esattamente, quanto costa, cosa succede dopo.',
        'La chiamata continua. L’addio è annullato per ora: dai all’interlocutore un’altra possibilità di rispondere ' +
            'nel merito - fai una domanda diretta nel tuo ruolo e attendi la risposta.',
    ],
    es: [
        'La llamada aún no ha terminado - la conversación continúa. Colgaste demasiado pronto: el interlocutor ' +
            'acaba de empezar y tú mismo aún no has escuchado qué te ofrecen. Permanece en tu rol y continúa ' +
            'la conversación: insiste en tu pregunta de fondo, brevemente y sin despedirte.',
        'La conversación todavía continúa - es pronto para terminar. No te despidas por segunda vez y no ' +
            'repitas tu réplica anterior: toma lo último que dijo el interlocutor y exige cosas concretas - qué se ' +
            'incluye exactamente, cuánto cuesta, qué sigue después.',
        'La llamada continúa. La despedida queda cancelada por ahora: dale al interlocutor una oportunidad más de ' +
            'responder al asunto - haz una pregunta directa en tu rol y espera la respuesta.',
    ],
}

export function carryOnInstruction(
    attempt: number,
    locale: AgentLocale = AGENT_LOCALE_DEFAULT,
    profile: SessionProfile = 'counterpart',
): string {
    const list =
        profile === 'counterpart'
            ? (CARRY_ON_INSTRUCTIONS[locale] ?? CARRY_ON_INSTRUCTIONS[AGENT_LOCALE_DEFAULT])
            : ASSISTANT_CARRY_ON
    const index = Math.min(Math.max(attempt, 1), list.length) - 1
    return resolvePrompt('carryOn', list[index] ?? list[0]!, { profile, locale, attempt })
}

export class HangupFloor {
    private deferrals = 0
    private readonly locale: AgentLocale

    constructor(
        locale: AgentLocale = AGENT_LOCALE_DEFAULT,
        private readonly profile: SessionProfile = 'counterpart',
    ) {
        this.locale = locale
    }

    /** How many times a hangup has been turned down so far. */
    get deferredCount(): number {
        return this.deferrals
    }

    request(elapsedSeconds: number, locale?: AgentLocale): HangupDecision {
        if (elapsedSeconds >= HARD_FLOOR_SECONDS) {
            return { kind: 'commit' }
        }
        this.deferrals += 1
        return {
            kind: 'defer',
            attempt: this.deferrals,
            instruction: carryOnInstruction(this.deferrals, locale ?? this.locale, this.profile),
        }
    }
}
