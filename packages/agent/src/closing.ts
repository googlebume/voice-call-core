import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'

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
export const WRAP_UP_INSTRUCTIONS: Record<AgentLocale, readonly string[]> = {
    uk: [
        'Відведений на цю розмову час вичерпано. Почни завершувати, але НЕ завершуй дзвінок цією ' +
            'реплікою: спитай, що менеджер не встиг сказати, і дай йому відповісти. Якщо менеджер ' +
            'мовчить - говори першим.',
        'Час вичерпано вже давно. Скажи, що тобі треба йти, і назви свою побутову причину - придумай ' +
            'її сам і щоразу іншу (інший дзвінок, кличуть у справах, нарада, кінець робочого дня, ' +
            'треба порадитися зі своїми). Причина - твоя людська обставина, а не докір менеджеру: ' +
            'ніколи не кажи, що завершуєш через брак фактів чи слабкі аргументи. Попроси підсумувати ' +
            'домовлене одним реченням і дочекайся відповіді - дзвінок ще не завершуй.',
        'Тепер завершуй: домовляй прощання своїми словами, тримаючись причини, яку вже назвав, і аж ' +
            'після того, як вимовив останню репліку до кінця, заверши дзвінок.',
    ],
    en: [
        'The time allocated for this conversation has expired. Start wrapping up, but do NOT end the ' +
            'call with this remark: ask what the manager has not had time to say, and let them reply. ' +
            'If the manager is silent, speak first.',
        'Time has been up for a while. Say that you need to go and give your everyday reason - invent ' +
            'it yourself and make it different each time (another call, called away on business, a meeting, ' +
            'end of the working day, need to consult your team). The reason is your personal circumstance, ' +
            'not a reproach to the manager: never say that you are ending due to lack of facts or weak ' +
            'arguments. Ask to summarize what was agreed in one sentence and wait for the reply - do not ' +
            'end the call yet.',
        'Now wrap up: say goodbye in your own words, sticking to the reason you already gave, and only ' +
            'after you have spoken the last remark to the end, end the call.',
    ],
    fr: [
        'Le temps alloué à cette conversation est écoulé. Commence à conclure, mais ne termine PAS l’appel ' +
            'avec cette réplique : demande ce que le manager n’a pas eu le temps de dire et laisse-le ' +
            'répondre. Si le manager est silencieux, parle en premier.',
        'Le temps est écoulé depuis un moment. Dis que tu dois y aller et donne une raison du quotidien - ' +
            'invente-la toi-même et change à chaque fois (un autre appel, appelé pour affaires, une réunion, ' +
            'fin de journée, besoin d’en discuter avec tes collègues). La raison est ta propre circonstance, ' +
            'pas un reproche au manager : ne dis jamais que tu termines par manque de faits ou par manque ' +
            'd’arguments solides. Demande de résumer l’accord en une phrase et attends la réponse - ne ' +
            'termine pas encore l’appel.',
        'Maintenant conclus : fais tes adieux avec tes propres mots, en restant fidèle à la raison déjà ' +
            'donnée, et seulement après avoir prononcé la dernière réplique jusqu’au bout, termine l’appel.',
    ],
    de: [
        'Die für dieses Gespräch vorgesehene Zeit ist abgelaufen. Beginne mit dem Abschluss, aber beende ' +
            'das Telefonat NICHT mit dieser Äußerung: Frage, was der Manager noch nicht sagen konnte, und ' +
            'lass ihn antworten. Wenn der Manager schweigt, sprich zuerst.',
        'Die Zeit ist schon längst abgelaufen. Sag, dass du gehen musst, und nenne einen alltäglichen Grund - ' +
            'erfinde ihn selbst und jedes Mal einen anderen (anderer Anruf, dringende Angelegenheit, ' +
            'Meeting, Feierabend, Rücksprache mit Kollegen erforderlich). Der Grund ist dein persönlicher ' +
            'Umstand, kein Vorwurf an den Manager: Sag niemals, dass du wegen fehlender Fakten oder schwacher ' +
            'Argumente beendest. Bitte darum, das Vereinbarte in einem Satz zusammenzufassen, und warte auf ' +
            'die Antwort - beende das Telefonat noch nicht.',
        'Jetzt beende das Gespräch: Verabschiede dich mit deinen eigenen Worten, bleibe bei dem bereits ' +
            'genannten Grund, und beende das Telefonat erst, nachdem du die letzte Äußerung vollständig ' +
            'ausgesprochen hast.',
    ],
    it: [
        'Il tempo assegnato a questa conversazione è scaduto. Inizia a concludere, ma NON terminare la ' +
            'chiamata con questa battuta: chiedi cosa il manager non ha fatto in tempo a dire e lascialo ' +
            'rispondere. Se il manager tace, parla per primo.',
        'Il tempo è scaduto da tempo. Di’ che devi andare e fornisci una motivazione quotidiana - ' +
            'inventala tu stesso e ogni volta diversa (un’altra chiamata, chiamato per lavoro, una riunione, ' +
            'fine giornata lavorativa, necessità di confrontarsi con i colleghi). La motivazione è una tua ' +
            'circostanza personale, non un rimprovero al manager: non dire mai che stai terminando per ' +
            'mancanza di fatti o argomentazioni deboli. Chiedi di riassumere quanto concordato in una frase ' +
            'e attendi la risposta - non terminare ancora la chiamata.',
        'Ora concludi: saluta con parole tue, attenendoti alla motivazione già data, e termina la ' +
            'chiamata solo dopo aver pronunciato l’ultima battuta fino alla fine.',
    ],
    es: [
        'El tiempo asignado para esta conversación se ha agotado. Empieza a cerrar, pero NO termines la ' +
            'llamada con esta réplica: pregunta qué no tuvo tiempo de decir el gerente y déjale responder. ' +
            'Si el gerente está en silencio, habla primero.',
        'El tiempo se ha agotado hace rato. Di que tienes que irte y da una razón cotidiana - invéntala ' +
            'tú mismo y distinta cada vez (otra llamada, te llaman por trabajo, una reunión, fin de la jornada ' +
            'laboral, consultar con tu equipo). La razón es tu circunstancia personal, no un reproche al ' +
            'gerente: nunca digas que terminas por falta de datos o argumentos débiles. Pide que resuma lo ' +
            'acordado en una frase y espera la respuesta - todavía no termines la llamada.',
        'Ahora termina: despídete con tus propias palabras, manteniéndote en la razón ya mencionada, y solo ' +
            'después de haber dicho la última réplica hasta el final, termina la llamada.',
    ],
}

export function wrapUpInstruction(attempt: number, locale: AgentLocale = AGENT_LOCALE_DEFAULT): string {
    const list = WRAP_UP_INSTRUCTIONS[locale] ?? WRAP_UP_INSTRUCTIONS[AGENT_LOCALE_DEFAULT]
    const index = Math.min(Math.max(attempt, 1), list.length) - 1
    return list[index] ?? list[0]!
}
