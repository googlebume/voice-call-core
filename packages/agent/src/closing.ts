import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'

// Pure state machine for post-deadline call closing; tested without timers or a model.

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

// Wrap-up instructions: land the call, invent a personal reason to leave, no fixed script.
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

/**
 * The wrap-up push is a developer message, so it lands after the whole system prompt and wins on
 * recency - which is exactly how a client told to ask no questions ended up asking one anyway at
 * the end of every timed call. The worker does not know the difficulty level, so instead of
 * deciding for the client it hands the decision back to the rule that owns it.
 */
const QUESTION_RULE_REMINDER: Record<AgentLocale, string> = {
    uk:
        'Якщо за вказівкою адміністратора про питання до менеджера ти питань не ставиш - не став ' +
        'їх і зараз: скажи те саме твердженням і зроби паузу.',
    en:
        'If the administrator rule about questions to the manager means you ask none, do not ask ' +
        'any now either: say the same as a statement and pause.',
    fr:
        'Si, selon la consigne de l’administrateur sur les questions au manager, tu n’en poses ' +
        'aucune, n’en pose pas non plus maintenant : dis la même chose sous forme d’affirmation ' +
        'et fais une pause.',
    de:
        'Wenn du nach der Vorgabe des Administrators zu Fragen an den Manager keine Fragen ' +
        'stellst, stelle auch jetzt keine: Sag dasselbe als Aussage und mach eine Pause.',
    it:
        'Se secondo l’indicazione dell’amministratore sulle domande al manager non poni domande, ' +
        'non porne nemmeno adesso: di’ la stessa cosa come affermazione e fai una pausa.',
    es:
        'Si según la indicación del administrador sobre las preguntas al gerente no haces ' +
        'preguntas, tampoco las hagas ahora: di lo mismo como una afirmación y haz una pausa.',
}

export function wrapUpInstruction(attempt: number, locale: AgentLocale = AGENT_LOCALE_DEFAULT): string {
    const list = WRAP_UP_INSTRUCTIONS[locale] ?? WRAP_UP_INSTRUCTIONS[AGENT_LOCALE_DEFAULT]
    const index = Math.min(Math.max(attempt, 1), list.length) - 1
    const instruction = list[index] ?? list[0]!
    const reminder = QUESTION_RULE_REMINDER[locale] ?? QUESTION_RULE_REMINDER[AGENT_LOCALE_DEFAULT]
    return `${instruction} ${reminder}`
}
