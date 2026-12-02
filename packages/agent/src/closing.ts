import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'
import type { SessionMode } from './session-config.js'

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
            'реплікою: спитай, що менеджер не встиг сказати, і дай йому відповісти. Якщо менеджер ' +
            'мовчить - говори першим.',
        'Час розмови майже вичерпано. Скажи, що тобі скоро треба йти, і назви свою побутову причину - придумай ' +
            'її сам і щоразу іншу (інший дзвінок, кличуть у справах, нарада, кінець робочого дня, ' +
            'треба порадитися зі своїми). Причина - твоя людська обставина, а не докір менеджеру: ' +
            'ніколи не кажи, що завершуєш через брак фактів чи слабкі аргументи. Попроси підсумувати ' +
            'домовлене одним реченням і дочекайся відповіді - дзвінок ще не завершуй.',
        'Тепер завершуй: домовляй прощання своїми словами, тримаючись причини, яку вже назвав, і аж ' +
            'після того, як вимовив останню репліку до кінця, заверши дзвінок. Не чекай згоди менеджера й не продовжуй переговори.',
    ],
    en: [
        'The time for this conversation is running out. Start leading it to a close, but do NOT end the ' +
            'call with this remark: ask what the manager has not had time to say, and let them reply. ' +
            'If the manager is silent, speak first.',
        'Time is almost up. Say that you need to go soon and give your everyday reason - invent ' +
            'it yourself and make it different each time (another call, called away on business, a meeting, ' +
            'end of the working day, need to consult your team). The reason is your personal circumstance, ' +
            'not a reproach to the manager: never say that you are ending due to lack of facts or weak ' +
            'arguments. Ask to summarize what was agreed in one sentence and wait for the reply - do not ' +
            'end the call yet.',
        'Now wrap up: say goodbye in your own words, sticking to the reason you already gave, and only ' +
            'after you have spoken the last remark to the end, end the call. Do not wait for the manager to agree and do not keep negotiating.',
    ],
    fr: [
        'Le temps de cette conversation touche à sa fin. Commence à conclure, mais ne termine PAS l’appel ' +
            'avec cette réplique : demande ce que le manager n’a pas eu le temps de dire et laisse-le ' +
            'répondre. Si le manager est silencieux, parle en premier.',
        'Le temps est presque écoulé. Dis que tu dois bientôt y aller et donne une raison du quotidien - ' +
            'invente-la toi-même et change à chaque fois (un autre appel, appelé pour affaires, une réunion, ' +
            'fin de journée, besoin d’en discuter avec tes collègues). La raison est ta propre circonstance, ' +
            'pas un reproche au manager : ne dis jamais que tu termines par manque de faits ou par manque ' +
            'd’arguments solides. Demande de résumer l’accord en une phrase et attends la réponse - ne ' +
            'termine pas encore l’appel.',
        'Maintenant conclus : fais tes adieux avec tes propres mots, en restant fidèle à la raison déjà ' +
            'donnée, et seulement après avoir prononcé la dernière réplique jusqu’au bout, termine l’appel. N’attends pas l’accord du manager et ne continue pas à négocier.',
    ],
    de: [
        'Die Zeit für dieses Gespräch geht zu Ende. Beginne mit dem Abschluss, aber beende ' +
            'das Telefonat NICHT mit dieser Äußerung: Frage, was der Manager noch nicht sagen konnte, und ' +
            'lass ihn antworten. Wenn der Manager schweigt, sprich zuerst.',
        'Die Zeit ist fast abgelaufen. Sag, dass du bald gehen musst, und nenne einen alltäglichen Grund - ' +
            'erfinde ihn selbst und jedes Mal einen anderen (anderer Anruf, dringende Angelegenheit, ' +
            'Meeting, Feierabend, Rücksprache mit Kollegen erforderlich). Der Grund ist dein persönlicher ' +
            'Umstand, kein Vorwurf an den Manager: Sag niemals, dass du wegen fehlender Fakten oder schwacher ' +
            'Argumente beendest. Bitte darum, das Vereinbarte in einem Satz zusammenzufassen, und warte auf ' +
            'die Antwort - beende das Telefonat noch nicht.',
        'Jetzt beende das Gespräch: Verabschiede dich mit deinen eigenen Worten, bleibe bei dem bereits ' +
            'genannten Grund, und beende das Telefonat erst, nachdem du die letzte Äußerung vollständig ' +
            'ausgesprochen hast. Warte nicht auf die Zustimmung des Managers und verhandle nicht weiter.',
    ],
    it: [
        'Il tempo per questa conversazione sta per finire. Inizia a concludere, ma NON terminare la ' +
            'chiamata con questa battuta: chiedi cosa il manager non ha fatto in tempo a dire e lascialo ' +
            'rispondere. Se il manager tace, parla per primo.',
        'Il tempo è quasi scaduto. Di’ che devi andare a breve e fornisci una motivazione quotidiana - ' +
            'inventala tu stesso e ogni volta diversa (un’altra chiamata, chiamato per lavoro, una riunione, ' +
            'fine giornata lavorativa, necessità di confrontarsi con i colleghi). La motivazione è una tua ' +
            'circostanza personale, non un rimprovero al manager: non dire mai che stai terminando per ' +
            'mancanza di fatti o argomentazioni deboli. Chiedi di riassumere quanto concordato in una frase ' +
            'e attendi la risposta - non terminare ancora la chiamata.',
        'Ora concludi: saluta con parole tue, attenendoti alla motivazione già data, e termina la ' +
            'chiamata solo dopo aver pronunciato l’ultima battuta fino alla fine. Non aspettare il consenso del manager e non continuare a trattare.',
    ],
    es: [
        'El tiempo de esta conversación se está acabando. Empieza a cerrar, pero NO termines la ' +
            'llamada con esta réplica: pregunta qué no tuvo tiempo de decir el gerente y déjale responder. ' +
            'Si el gerente está en silencio, habla primero.',
        'El tiempo casi se ha agotado. Di que tienes que irte pronto y da una razón cotidiana - invéntala ' +
            'tú mismo y distinta cada vez (otra llamada, te llaman por trabajo, una reunión, fin de la jornada ' +
            'laboral, consultar con tu equipo). La razón es tu circunstancia personal, no un reproche al ' +
            'gerente: nunca digas que terminas por falta de datos o argumentos débiles. Pide que resuma lo ' +
            'acordado en una frase y espera la respuesta - todavía no termines la llamada.',
        'Ahora termina: despídete con tus propias palabras, manteniéndote en la razón ya mencionada, y solo ' +
            'después de haber dicho la última réplica hasta el final, termina la llamada. No esperes a que el gerente esté de acuerdo y no sigas negociando.',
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

// Wrap-up of a course interview (mode authoring): Marta is the platform's methodologist, not a
// client, so she warns that about a minute is left, summarizes what she heard and ends with
// brief_ready, or not_enough_data when the company never said what it sells.
export const AUTHORING_WRAP_UP_INSTRUCTIONS: Record<AgentLocale, readonly string[]> = {
    uk: [
        'До кінця інтерв\'ю лишилася приблизно хвилина. Скажи про це одним коротким реченням, підсумуй ' +
            'почуте у 3-4 реченнях і спитай: «Все правильно? Щось додати?». Дзвінок цією реплікою не завершуй.',
        'Час інтерв\'ю майже вичерпано. Нових питань не став. Якщо адміністратор уже відповів на підсумок, ' +
            'подякуй, скажи, що бриф з\'явиться на екрані, і заверши дзвінок з результатом brief_ready; якщо досі ' +
            'невідомо, що продає компанія (ні з розмови, ні з даних вище), - з результатом not_enough_data.',
        'Тепер завершуй: одним реченням подякуй і скажи, що бриф з\'явиться на екрані, і після того, як ' +
            'договориш, заверши дзвінок з результатом brief_ready (not_enough_data, якщо досі невідомо, ' +
            'що продає компанія). Не чекай відповіді і не став питань.',
    ],
    en: [
        'About a minute of the interview is left. Say so in one short sentence, summarize what you heard ' +
            'in 3-4 sentences and ask: "Is that right? Anything to add?". Do not end the call with this remark.',
        'The interview time is almost up. Ask no new questions. If the administrator has answered the ' +
            'summary, thank them, say that the brief will appear on the screen and end the call with the ' +
            'outcome brief_ready; if what the company sells is still unknown (neither said nor given above), with not_enough_data.',
        'Now wrap up: in one sentence thank them and say that the brief will appear on the screen, and ' +
            'once you have finished speaking, end the call with the outcome brief_ready (not_enough_data ' +
            'if what the company sells is still unknown). Do not wait for a reply and ask no questions.',
    ],
    fr: [
        'Il reste environ une minute d’entretien. Dis-le en une courte phrase, résume ce que tu as ' +
            'entendu en 3-4 phrases et demande : « Est-ce correct ? Quelque chose à ajouter ? ». Ne termine ' +
            'pas l’appel avec cette réplique.',
        'Le temps de l’entretien est presque écoulé. Ne pose plus de nouvelles questions. Si ' +
            'l’administrateur a répondu au résumé, remercie-le, dis que le brief apparaîtra à l’écran et ' +
            'termine l’appel avec le résultat brief_ready ; si ce que vend l’entreprise reste inconnu ' +
            '(ni dit ni fourni plus haut), avec not_enough_data.',
        'Maintenant conclus : en une phrase, remercie et dis que le brief apparaîtra à l’écran, puis, une ' +
            'fois ta réplique terminée, termine l’appel avec le résultat brief_ready (not_enough_data si ce ' +
            'que vend l’entreprise reste inconnu). N’attends pas de réponse et ne pose pas de questions.',
    ],
    de: [
        'Vom Interview bleibt etwa eine Minute. Sag das in einem kurzen Satz, fasse das Gehörte in ' +
            '3-4 Sätzen zusammen und frage: „Stimmt das so? Möchten Sie etwas ergänzen?“. Beende das ' +
            'Telefonat NICHT mit dieser Äußerung.',
        'Die Zeit für das Interview ist fast um. Stelle keine neuen Fragen. Wenn der Administrator auf ' +
            'die Zusammenfassung geantwortet hat, bedanke dich, sag, dass das Briefing auf dem Bildschirm ' +
            'erscheint, und beende das Telefonat mit dem Ergebnis brief_ready; ist weiterhin unbekannt, was das ' +
            'Unternehmen verkauft (weder gesagt noch oben angegeben), mit not_enough_data.',
        'Jetzt abschließen: Bedanke dich in einem Satz und sag, dass das Briefing auf dem Bildschirm ' +
            'erscheint, und beende das Telefonat, sobald du ausgesprochen hast, mit dem Ergebnis ' +
            'brief_ready (not_enough_data, wenn weiterhin unbekannt ist, was das Unternehmen verkauft). Warte ' +
            'auf keine Antwort und stelle keine Fragen.',
    ],
    it: [
        'Manca circa un minuto alla fine dell’intervista. Dillo in una breve frase, riassumi ciò che hai ' +
            'sentito in 3-4 frasi e chiedi: «È corretto? Qualcosa da aggiungere?». Non terminare la ' +
            'chiamata con questa battuta.',
        'Il tempo dell’intervista è quasi scaduto. Non fare nuove domande. Se l’amministratore ha ' +
            'risposto al riepilogo, ringrazia, di’ che il brief apparirà sullo schermo e termina la ' +
            'chiamata con l’esito brief_ready; se ancora non si sa cosa vende l’azienda (né detto né ' +
            'indicato sopra), con not_enough_data.',
        'Ora concludi: in una frase ringrazia e di’ che il brief apparirà sullo schermo e, finita la ' +
            'battuta, termina la chiamata con l’esito brief_ready (not_enough_data se ancora non si ' +
            'sa cosa vende l’azienda). Non aspettare risposta e non fare domande.',
    ],
    es: [
        'Queda aproximadamente un minuto de entrevista. Dilo en una frase corta, resume lo que has ' +
            'escuchado en 3-4 frases y pregunta: «¿Es correcto? ¿Algo que añadir?». No termines la ' +
            'llamada con esta intervención.',
        'El tiempo de la entrevista casi se ha agotado. No hagas preguntas nuevas. Si el administrador ' +
            'ha respondido al resumen, agradécelo, di que el brief aparecerá en la pantalla y termina la ' +
            'llamada con el resultado brief_ready; si todavía no se sabe qué vende la empresa (ni ' +
            'se dijo ni consta arriba), con not_enough_data.',
        'Ahora cierra: en una frase agradece y di que el brief aparecerá en la pantalla y, cuando ' +
            'termines de hablar, termina la llamada con el resultado brief_ready (not_enough_data si ' +
            'todavía no se sabe qué vende la empresa). No esperes respuesta ni hagas preguntas.',
    ],
}

export function wrapUpInstruction(
    attempt: number,
    locale: AgentLocale = AGENT_LOCALE_DEFAULT,
    mode: SessionMode = 'training',
): string {
    const source = mode === 'authoring' ? AUTHORING_WRAP_UP_INSTRUCTIONS : WRAP_UP_INSTRUCTIONS
    const list = source[locale] ?? source[AGENT_LOCALE_DEFAULT]
    const index = Math.min(Math.max(attempt, 1), list.length) - 1
    const instruction = list[index] ?? list[0]!
    if (mode === 'authoring') {
        // The question reminder is about the client's rule for questions to the manager.
        return instruction
    }
    const reminder = QUESTION_RULE_REMINDER[locale] ?? QUESTION_RULE_REMINDER[AGENT_LOCALE_DEFAULT]
    return `${instruction} ${reminder}`
}
