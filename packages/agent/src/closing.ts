import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'
import { ASSISTANT_WRAP_UP, INTERVIEW_WRAP_UP, resolvePrompt, type SessionProfile } from './prompts.js'

export type ClosingPhase = 'open' | 'closing'

export type ClosingAction = { kind: 'none' } | { kind: 'wrap_up'; attempt: number }

export interface ClosingPolicy {
    wrapUpAfterSeconds: number
    overtimeAfterSeconds: number
    endBySeconds: number
    escalateEverySeconds?: number
    finalRepeatSeconds?: number
}

const DEFAULT_ESCALATE_EVERY_SECONDS = 30

const DEFAULT_FINAL_REPEAT_SECONDS = 10

const WRAP_UP_LADDER: readonly number[] = [0, 0.4, 0.75]

export class ClosingSupervisor {
    private readonly wrapUpAfterSeconds: number
    private readonly overtimeAfterSeconds: number
    private readonly endBySeconds: number
    private readonly escalateEverySeconds: number
    private readonly finalRepeatSeconds: number
    private attempts = 0
    private lastPushAtSeconds: number | null = null

    constructor(policy: ClosingPolicy) {
        this.wrapUpAfterSeconds = policy.wrapUpAfterSeconds
        this.overtimeAfterSeconds = policy.overtimeAfterSeconds
        this.endBySeconds = policy.endBySeconds
        this.escalateEverySeconds = policy.escalateEverySeconds ?? DEFAULT_ESCALATE_EVERY_SECONDS
        this.finalRepeatSeconds = policy.finalRepeatSeconds ?? DEFAULT_FINAL_REPEAT_SECONDS
    }

    get phase(): ClosingPhase {
        return this.attempts > 0 ? 'closing' : 'open'
    }

    isPastEndBy(elapsedSeconds: number): boolean {
        return this.endBySeconds > this.wrapUpAfterSeconds && elapsedSeconds >= this.endBySeconds
    }

    isOvertime(elapsedSeconds: number): boolean {
        return this.overtimeAfterSeconds > 0 && elapsedSeconds >= this.overtimeAfterSeconds
    }

    check(elapsedSeconds: number): ClosingAction {
        if (this.wrapUpAfterSeconds <= 0 || elapsedSeconds < this.wrapUpAfterSeconds) {
            return { kind: 'none' }
        }
        if (this.endBySeconds <= this.wrapUpAfterSeconds) {
            return this.repeatEvery(elapsedSeconds, this.escalateEverySeconds)
        }
        if (this.attempts >= WRAP_UP_LADDER.length) {
            return this.repeatEvery(elapsedSeconds, this.finalRepeatSeconds)
        }
        const due = this.dueLadderSteps(elapsedSeconds)
        if (due <= this.attempts) {
            return { kind: 'none' }
        }
        this.attempts = due - 1
        return this.push(elapsedSeconds)
    }

    private dueLadderSteps(elapsedSeconds: number): number {
        const span = this.endBySeconds - this.wrapUpAfterSeconds
        return WRAP_UP_LADDER.filter((step) => elapsedSeconds >= this.wrapUpAfterSeconds + span * step).length
    }

    private repeatEvery(elapsedSeconds: number, intervalSeconds: number): ClosingAction {
        if (this.lastPushAtSeconds !== null && elapsedSeconds - this.lastPushAtSeconds < intervalSeconds) {
            return { kind: 'none' }
        }
        return this.push(elapsedSeconds)
    }

    private push(elapsedSeconds: number): ClosingAction {
        this.lastPushAtSeconds = elapsedSeconds
        this.attempts += 1
        return { kind: 'wrap_up', attempt: this.attempts }
    }
}

// Wrap-up instructions: land the call, invent a personal reason to leave, no fixed script.
export const WRAP_UP_INSTRUCTIONS: Record<AgentLocale, readonly string[]> = {
    uk: [
        'Час розмови добігає кінця. Почни підводити розмову до завершення, але НЕ завершуй дзвінок цією ' +
            'реплікою: спитай, що співрозмовник не встиг сказати, і дай йому відповісти. Якщо співрозмовник ' +
            'мовчить - говори першим.',
        'Час розмови майже вичерпано. Скажи, що тобі скоро треба йти, і назви свою побутову причину - придумай ' +
            'її сам і щоразу іншу (інший дзвінок, кличуть у справах, нарада, кінець робочого дня, ' +
            'треба порадитися зі своїми). Причина - твоя людська обставина, а не докір співрозмовнику: ' +
            'ніколи не кажи, що завершуєш через брак фактів чи слабкі аргументи. Попроси підсумувати ' +
            'домовлене одним реченням і дочекайся відповіді - дзвінок ще не завершуй.',
        'Тепер завершуй: домовляй прощання своїми словами, тримаючись причини, яку вже назвав, і аж ' +
            'після того, як вимовив останню репліку до кінця, заверши дзвінок. Не чекай згоди співрозмовника й не продовжуй переговори.',
    ],
    en: [
        'The time for this conversation is running out. Start leading it to a close, but do NOT end the ' +
            'call with this remark: ask what the other person has not had time to say, and let them reply. ' +
            'If the other person is silent, speak first.',
        'Time is almost up. Say that you need to go soon and give your everyday reason - invent ' +
            'it yourself and make it different each time (another call, called away on business, a meeting, ' +
            'end of the working day, need to consult your team). The reason is your personal circumstance, ' +
            'not a reproach to the other person: never say that you are ending due to lack of facts or weak ' +
            'arguments. Ask to summarize what was agreed in one sentence and wait for the reply - do not ' +
            'end the call yet.',
        'Now wrap up: say goodbye in your own words, sticking to the reason you already gave, and only ' +
            'after you have spoken the last remark to the end, end the call. Do not wait for the other person to agree and do not keep negotiating.',
    ],
    fr: [
        'Le temps de cette conversation touche à sa fin. Commence à conclure, mais ne termine PAS l’appel ' +
            'avec cette réplique : demande ce que l’interlocuteur n’a pas eu le temps de dire et laisse-le ' +
            'répondre. Si l’interlocuteur est silencieux, parle en premier.',
        'Le temps est presque écoulé. Dis que tu dois bientôt y aller et donne une raison du quotidien - ' +
            'invente-la toi-même et change à chaque fois (un autre appel, appelé pour affaires, une réunion, ' +
            'fin de journée, besoin d’en discuter avec tes collègues). La raison est ta propre circonstance, ' +
            'pas un reproche à l’interlocuteur : ne dis jamais que tu termines par manque de faits ou par manque ' +
            'd’arguments solides. Demande de résumer l’accord en une phrase et attends la réponse - ne ' +
            'termine pas encore l’appel.',
        'Maintenant conclus : fais tes adieux avec tes propres mots, en restant fidèle à la raison déjà ' +
            'donnée, et seulement après avoir prononcé la dernière réplique jusqu’au bout, termine l’appel. N’attends pas l’accord de l’interlocuteur et ne continue pas à négocier.',
    ],
    de: [
        'Die Zeit für dieses Gespräch geht zu Ende. Beginne mit dem Abschluss, aber beende ' +
            'das Telefonat NICHT mit dieser Äußerung: Frage, was der Gesprächspartner noch nicht sagen konnte, und ' +
            'lass ihn antworten. Wenn der Gesprächspartner schweigt, sprich zuerst.',
        'Die Zeit ist fast abgelaufen. Sag, dass du bald gehen musst, und nenne einen alltäglichen Grund - ' +
            'erfinde ihn selbst und jedes Mal einen anderen (anderer Anruf, dringende Angelegenheit, ' +
            'Meeting, Feierabend, Rücksprache mit Kollegen erforderlich). Der Grund ist dein persönlicher ' +
            'Umstand, kein Vorwurf an den Gesprächspartner: Sag niemals, dass du wegen fehlender Fakten oder schwacher ' +
            'Argumente beendest. Bitte darum, das Vereinbarte in einem Satz zusammenzufassen, und warte auf ' +
            'die Antwort - beende das Telefonat noch nicht.',
        'Jetzt beende das Gespräch: Verabschiede dich mit deinen eigenen Worten, bleibe bei dem bereits ' +
            'genannten Grund, und beende das Telefonat erst, nachdem du die letzte Äußerung vollständig ' +
            'ausgesprochen hast. Warte nicht auf die Zustimmung des Gesprächspartners und verhandle nicht weiter.',
    ],
    it: [
        'Il tempo per questa conversazione sta per finire. Inizia a concludere, ma NON terminare la ' +
            'chiamata con questa battuta: chiedi cosa l’interlocutore non ha fatto in tempo a dire e lascialo ' +
            'rispondere. Se l’interlocutore tace, parla per primo.',
        'Il tempo è quasi scaduto. Di’ che devi andare a breve e fornisci una motivazione quotidiana - ' +
            'inventala tu stesso e ogni volta diversa (un’altra chiamata, chiamato per lavoro, una riunione, ' +
            'fine giornata lavorativa, necessità di confrontarsi con i colleghi). La motivazione è una tua ' +
            'circostanza personale, non un rimprovero all’interlocutore: non dire mai che stai terminando per ' +
            'mancanza di fatti o argomentazioni deboli. Chiedi di riassumere quanto concordato in una frase ' +
            'e attendi la risposta - non terminare ancora la chiamata.',
        'Ora concludi: saluta con parole tue, attenendoti alla motivazione già data, e termina la ' +
            'chiamata solo dopo aver pronunciato l’ultima battuta fino alla fine. Non aspettare il consenso dell’interlocutore e non continuare a trattare.',
    ],
    es: [
        'El tiempo de esta conversación se está acabando. Empieza a cerrar, pero NO termines la ' +
            'llamada con esta réplica: pregunta qué no tuvo tiempo de decir el interlocutor y déjale responder. ' +
            'Si el interlocutor está en silencio, habla primero.',
        'El tiempo casi se ha agotado. Di que tienes que irte pronto y da una razón cotidiana - invéntala ' +
            'tú mismo y distinta cada vez (otra llamada, te llaman por trabajo, una reunión, fin de la jornada ' +
            'laboral, consultar con tu equipo). La razón es tu circunstancia personal, no un reproche al ' +
            'interlocutor: nunca digas que terminas por falta de datos o argumentos débiles. Pide que resuma lo ' +
            'acordado en una frase y espera la respuesta - todavía no termines la llamada.',
        'Ahora termina: despídete con tus propias palabras, manteniéndote en la razón ya mencionada, y solo ' +
            'después de haber dicho la última réplica hasta el final, termina la llamada. No esperes a que el interlocutor esté de acuerdo y no sigas negociando.',
    ],
}

/**
 * The wrap-up push is a developer message, so it lands after the whole system prompt and wins on
 * recency - which is exactly how an agent told to ask no questions ended up asking one anyway at
 * the end of every timed call. The worker does not know the difficulty level, so instead of
 * deciding for the agent it hands the decision back to the rule that owns it.
 */
const QUESTION_RULE_REMINDER: Record<AgentLocale, string> = {
    uk:
        'Якщо за твоєю інструкцією ти питань не ставиш - не став ' +
        'їх і зараз: скажи те саме твердженням і зроби паузу.',
    en:
        'If your instructions mean you ask no questions, do not ask ' +
        'any now either: say the same as a statement and pause.',
    fr:
        'Si, selon tes instructions, tu ne poses pas de questions et n’en poses ' +
        'aucune, n’en pose pas non plus maintenant : dis la même chose sous forme d’affirmation ' +
        'et fais une pause.',
    de:
        'Wenn du nach deinen Anweisungen keine Fragen ' +
        'stellst, stelle auch jetzt keine: Sag dasselbe als Aussage und mach eine Pause.',
    it:
        'Se secondo le tue istruzioni non poni domande, ' +
        'non porne nemmeno adesso: di’ la stessa cosa come affermazione e fai una pausa.',
    es:
        'Si según tus instrucciones no haces ' +
        'preguntas, tampoco las hagas ahora: di lo mismo como una afirmación y haz una pausa.',
}

export function wrapUpInstruction(
    attempt: number,
    locale: AgentLocale = AGENT_LOCALE_DEFAULT,
    profile: SessionProfile = 'counterpart',
): string {
    const list =
        profile === 'counterpart'
            ? (WRAP_UP_INSTRUCTIONS[locale] ?? WRAP_UP_INSTRUCTIONS[AGENT_LOCALE_DEFAULT])
            : profile === 'interview'
              ? INTERVIEW_WRAP_UP
              : ASSISTANT_WRAP_UP
    const index = Math.min(Math.max(attempt, 1), list.length) - 1
    const instruction = list[index] ?? list[0]!
    const reminder = QUESTION_RULE_REMINDER[locale] ?? QUESTION_RULE_REMINDER[AGENT_LOCALE_DEFAULT]
    const text = profile === 'counterpart' ? `${instruction} ${reminder}` : instruction
    return resolvePrompt('wrapUp', text, { profile, locale, attempt })
}
