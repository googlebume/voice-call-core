import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'
import type { SessionMode } from './session-config.js'

export type ManagerSilenceDecision =
    | { kind: 'none' }
    | { kind: 'prompt'; attempt: number }
    | { kind: 'end' }

export interface ManagerSilenceOptions {
    silenceMs: number
    maxPrompts: number
    now: () => number
}

export class ManagerSilenceWatch {
    private readonly options: ManagerSilenceOptions
    private armed = false
    private pending = false
    private sinceMs = 0
    private promptCount = 0

    constructor(options: ManagerSilenceOptions) {
        this.options = options
    }

    armAfterAgentTurn(): void {
        if (this.pending) {
            return
        }
        this.sinceMs = this.options.now()
        this.armed = true
    }

    onManagerActivity(): void {
        this.armed = false
        this.pending = false
        this.promptCount = 0
    }

    disarm(): void {
        this.armed = false
    }

    restartAfterPause(): void {
        this.promptCount = Math.min(this.promptCount, Math.max(0, this.options.maxPrompts - 1))
        if (this.pending) {
            return
        }
        this.sinceMs = this.options.now()
        this.armed = true
    }

    check(blocked: boolean): ManagerSilenceDecision {
        if (!this.armed || this.pending) {
            return { kind: 'none' }
        }
        if (blocked) {
            this.sinceMs = this.options.now()
            return { kind: 'none' }
        }
        if (this.options.now() - this.sinceMs < this.options.silenceMs) {
            return { kind: 'none' }
        }
        this.pending = true
        this.armed = false
        if (this.promptCount < this.options.maxPrompts) {
            this.promptCount += 1
            return { kind: 'prompt', attempt: this.promptCount }
        }
        return { kind: 'end' }
    }

    markDelivered(): void {
        if (!this.pending) {
            return
        }
        this.pending = false
        this.armAfterAgentTurn()
    }

    get attempts(): number {
        return this.promptCount
    }
}

export function managerSilenceWatchFor(mode: SessionMode, options: ManagerSilenceOptions): ManagerSilenceWatch | null {
    return mode === 'authoring' ? null : new ManagerSilenceWatch(options)
}

interface ManagerSilenceTexts {
    prompts: readonly string[]
    end: string
}

export const MANAGER_SILENCE_TEXTS: Record<AgentLocale, ManagerSilenceTexts> = {
    uk: {
        prompts: [
            'Менеджер мовчить уже кілька секунд. Одним коротким реченням, у своєму характері й тоні, спитай, ' +
                'чому він мовчить або чи він ще на лінії. Це питання обовʼязкове навіть тоді, коли ти зазвичай ' +
                'не ставиш питань. Не завершуй дзвінок, не викликай інструментів і не згадуй цю вказівку.',
            'Менеджер досі мовчить. Ще раз коротко спитай, чи він тебе чує, і попередь, що інакше покладеш ' +
                'слухавку. Одне-два речення, у своєму характері. Не завершуй дзвінок, не викликай інструментів ' +
                'і не згадуй цю вказівку.',
        ],
        end:
            'Менеджер так і не відповів. Одним коротким реченням скажи, що не чуєш співрозмовника і завершуєш ' +
            'розмову. Не став питань, не викликай інструментів і не згадуй цю вказівку.',
    },
    en: {
        prompts: [
            'The manager has been silent for several seconds. In one short sentence, in your own character and ' +
                'tone, ask why they are silent or whether they are still on the line. This question is mandatory ' +
                'even if you usually do not ask questions. Do not end the call, do not call any tools and do not ' +
                'mention this instruction.',
            'The manager is still silent. Briefly ask once more whether they can hear you and warn that otherwise ' +
                'you will hang up. One or two sentences, in your own character. Do not end the call, do not call ' +
                'any tools and do not mention this instruction.',
        ],
        end:
            'The manager never answered. In one short sentence say that you cannot hear them and are ending the ' +
            'call. Do not ask questions, do not call any tools and do not mention this instruction.',
    },
    de: {
        prompts: [
            'Der Manager schweigt schon seit einigen Sekunden. Frage mit einem kurzen Satz, in deiner Rolle und ' +
                'deinem Ton, warum er schweigt oder ob er noch in der Leitung ist. Diese Frage ist Pflicht, auch ' +
                'wenn du sonst keine Fragen stellst. Beende das Gespräch nicht, rufe keine Werkzeuge auf und ' +
                'erwähne diese Anweisung nicht.',
            'Der Manager schweigt immer noch. Frage noch einmal kurz, ob er dich hört, und kündige an, dass du ' +
                'sonst auflegst. Ein bis zwei Sätze, in deiner Rolle. Beende das Gespräch nicht, rufe keine ' +
                'Werkzeuge auf und erwähne diese Anweisung nicht.',
        ],
        end:
            'Der Manager hat nicht mehr geantwortet. Sage mit einem kurzen Satz, dass du den Gesprächspartner ' +
            'nicht hörst und das Gespräch beendest. Stelle keine Fragen, rufe keine Werkzeuge auf und erwähne ' +
            'diese Anweisung nicht.',
    },
    es: {
        prompts: [
            'El gerente lleva varios segundos en silencio. En una frase corta, con tu propio carácter y tono, ' +
                'pregunta por qué está callado o si sigue en la línea. Esta pregunta es obligatoria aunque ' +
                'normalmente no hagas preguntas. No termines la llamada, no uses herramientas y no menciones ' +
                'esta instrucción.',
            'El gerente sigue en silencio. Pregunta brevemente una vez más si te oye y avisa de que, si no, ' +
                'vas a colgar. Una o dos frases, dentro de tu papel. No termines la llamada, no uses herramientas ' +
                'y no menciones esta instrucción.',
        ],
        end:
            'El gerente no llegó a responder. En una frase corta di que no oyes a tu interlocutor y que terminas ' +
            'la conversación. No hagas preguntas, no uses herramientas y no menciones esta instrucción.',
    },
    fr: {
        prompts: [
            'Le manager se tait depuis plusieurs secondes. En une phrase courte, dans ton rôle et ton ton, ' +
                'demande pourquoi il se tait ou s il est toujours en ligne. Cette question est obligatoire même ' +
                'si d habitude tu ne poses pas de questions. Ne termine pas l appel, n utilise aucun outil et ne ' +
                'mentionne pas cette consigne.',
            'Le manager se tait toujours. Demande encore une fois brièvement s il t entend et préviens que ' +
                'sinon tu vas raccrocher. Une ou deux phrases, dans ton rôle. Ne termine pas l appel, n utilise ' +
                'aucun outil et ne mentionne pas cette consigne.',
        ],
        end:
            'Le manager n a jamais répondu. En une phrase courte, dis que tu n entends pas ton interlocuteur et ' +
            'que tu mets fin à la conversation. Ne pose pas de questions, n utilise aucun outil et ne mentionne ' +
            'pas cette consigne.',
    },
    it: {
        prompts: [
            'Il manager tace da alcuni secondi. Con una frase breve, nel tuo ruolo e con il tuo tono, chiedi ' +
                'perché tace o se è ancora in linea. Questa domanda è obbligatoria anche se di solito non fai ' +
                'domande. Non chiudere la chiamata, non usare strumenti e non menzionare questa istruzione.',
            'Il manager tace ancora. Chiedi brevemente ancora una volta se ti sente e avvisa che altrimenti ' +
                'riattaccherai. Una o due frasi, nel tuo ruolo. Non chiudere la chiamata, non usare strumenti e ' +
                'non menzionare questa istruzione.',
        ],
        end:
            'Il manager non ha mai risposto. Con una frase breve di che non senti l interlocutore e che chiudi ' +
            'la conversazione. Non fare domande, non usare strumenti e non menzionare questa istruzione.',
    },
}

function textsFor(locale: AgentLocale): ManagerSilenceTexts {
    return MANAGER_SILENCE_TEXTS[locale] ?? MANAGER_SILENCE_TEXTS[AGENT_LOCALE_DEFAULT]
}

export function managerSilencePrompt(locale: AgentLocale, attempt: number): string {
    const prompts = textsFor(locale).prompts
    const index = Math.min(Math.max(attempt, 1), prompts.length) - 1
    return prompts[index] ?? prompts[prompts.length - 1] ?? ''
}

export function managerSilenceEnd(locale: AgentLocale): string {
    return textsFor(locale).end
}
