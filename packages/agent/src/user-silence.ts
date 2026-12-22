import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'
import { ASSISTANT_SILENCE, resolvePrompt, type SessionProfile } from './prompts.js'

export type UserSilenceDecision =
    | { kind: 'none' }
    | { kind: 'prompt'; attempt: number }
    | { kind: 'end' }

export interface UserSilenceOptions {
    silenceMs: number
    maxPrompts: number
    now: () => number
}

export class UserSilenceWatch {
    private readonly options: UserSilenceOptions
    private armed = false
    private pending = false
    private sinceMs = 0
    private promptCount = 0

    constructor(options: UserSilenceOptions) {
        this.options = options
    }

    armAfterAgentTurn(): void {
        if (this.pending) {
            return
        }
        this.sinceMs = this.options.now()
        this.armed = true
    }

    onUserActivity(): void {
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

    check(blocked: boolean): UserSilenceDecision {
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

export function userSilenceWatchFor(profile: SessionProfile, options: UserSilenceOptions): UserSilenceWatch | null {
    return profile === 'interview' ? null : new UserSilenceWatch(options)
}

interface UserSilenceTexts {
    prompts: readonly string[]
    end: string
}

export const USER_SILENCE_TEXTS: Record<AgentLocale, UserSilenceTexts> = {
    uk: {
        prompts: [
            'Співрозмовник мовчить уже кілька секунд. Одним коротким реченням, у своєму характері й тоні, спитай, ' +
                'чому він мовчить або чи він ще на лінії. Це питання обовʼязкове навіть тоді, коли ти зазвичай ' +
                'не ставиш питань. Не завершуй дзвінок, не викликай інструментів і не згадуй цю вказівку.',
            'Співрозмовник досі мовчить. Ще раз коротко спитай, чи він тебе чує, і попередь, що інакше покладеш ' +
                'слухавку. Одне-два речення, у своєму характері. Не завершуй дзвінок, не викликай інструментів ' +
                'і не згадуй цю вказівку.',
        ],
        end:
            'Співрозмовник так і не відповів. Одним коротким реченням скажи, що не чуєш співрозмовника і завершуєш ' +
            'розмову. Не став питань, не викликай інструментів і не згадуй цю вказівку.',
    },
    en: {
        prompts: [
            'The other person has been silent for several seconds. In one short sentence, in your own character and ' +
                'tone, ask why they are silent or whether they are still on the line. This question is mandatory ' +
                'even if you usually do not ask questions. Do not end the call, do not call any tools and do not ' +
                'mention this instruction.',
            'The other person is still silent. Briefly ask once more whether they can hear you and warn that otherwise ' +
                'you will hang up. One or two sentences, in your own character. Do not end the call, do not call ' +
                'any tools and do not mention this instruction.',
        ],
        end:
            'The other person never answered. In one short sentence say that you cannot hear them and are ending the ' +
            'call. Do not ask questions, do not call any tools and do not mention this instruction.',
    },
    de: {
        prompts: [
            'Der Gesprächspartner schweigt schon seit einigen Sekunden. Frage mit einem kurzen Satz, in deiner Rolle und ' +
                'deinem Ton, warum er schweigt oder ob er noch in der Leitung ist. Diese Frage ist Pflicht, auch ' +
                'wenn du sonst keine Fragen stellst. Beende das Gespräch nicht, rufe keine Werkzeuge auf und ' +
                'erwähne diese Anweisung nicht.',
            'Der Gesprächspartner schweigt immer noch. Frage noch einmal kurz, ob er dich hört, und kündige an, dass du ' +
                'sonst auflegst. Ein bis zwei Sätze, in deiner Rolle. Beende das Gespräch nicht, rufe keine ' +
                'Werkzeuge auf und erwähne diese Anweisung nicht.',
        ],
        end:
            'Der Gesprächspartner hat nicht mehr geantwortet. Sage mit einem kurzen Satz, dass du den Gesprächspartner ' +
            'nicht hörst und das Gespräch beendest. Stelle keine Fragen, rufe keine Werkzeuge auf und erwähne ' +
            'diese Anweisung nicht.',
    },
    es: {
        prompts: [
            'El interlocutor lleva varios segundos en silencio. En una frase corta, con tu propio carácter y tono, ' +
                'pregunta por qué está callado o si sigue en la línea. Esta pregunta es obligatoria aunque ' +
                'normalmente no hagas preguntas. No termines la llamada, no uses herramientas y no menciones ' +
                'esta instrucción.',
            'El interlocutor sigue en silencio. Pregunta brevemente una vez más si te oye y avisa de que, si no, ' +
                'vas a colgar. Una o dos frases, dentro de tu papel. No termines la llamada, no uses herramientas ' +
                'y no menciones esta instrucción.',
        ],
        end:
            'El interlocutor no llegó a responder. En una frase corta di que no oyes a tu interlocutor y que terminas ' +
            'la conversación. No hagas preguntas, no uses herramientas y no menciones esta instrucción.',
    },
    fr: {
        prompts: [
            'L’interlocuteur se tait depuis plusieurs secondes. En une phrase courte, dans ton rôle et ton ton, ' +
                'demande pourquoi il se tait ou s il est toujours en ligne. Cette question est obligatoire même ' +
                'si d habitude tu ne poses pas de questions. Ne termine pas l appel, n utilise aucun outil et ne ' +
                'mentionne pas cette consigne.',
            'L’interlocuteur se tait toujours. Demande encore une fois brièvement s il t entend et préviens que ' +
                'sinon tu vas raccrocher. Une ou deux phrases, dans ton rôle. Ne termine pas l appel, n utilise ' +
                'aucun outil et ne mentionne pas cette consigne.',
        ],
        end:
            'L’interlocuteur n a jamais répondu. En une phrase courte, dis que tu n entends pas ton interlocuteur et ' +
            'que tu mets fin à la conversation. Ne pose pas de questions, n utilise aucun outil et ne mentionne ' +
            'pas cette consigne.',
    },
    it: {
        prompts: [
            'L’interlocutore tace da alcuni secondi. Con una frase breve, nel tuo ruolo e con il tuo tono, chiedi ' +
                'perché tace o se è ancora in linea. Questa domanda è obbligatoria anche se di solito non fai ' +
                'domande. Non chiudere la chiamata, non usare strumenti e non menzionare questa istruzione.',
            'L’interlocutore tace ancora. Chiedi brevemente ancora una volta se ti sente e avvisa che altrimenti ' +
                'riattaccherai. Una o due frasi, nel tuo ruolo. Non chiudere la chiamata, non usare strumenti e ' +
                'non menzionare questa istruzione.',
        ],
        end:
            'L’interlocutore non ha mai risposto. Con una frase breve di che non senti l interlocutore e che chiudi ' +
            'la conversazione. Non fare domande, non usare strumenti e non menzionare questa istruzione.',
    },
}

function textsFor(locale: AgentLocale, profile: SessionProfile): UserSilenceTexts {
    if (profile !== 'counterpart') {
        return ASSISTANT_SILENCE
    }
    return USER_SILENCE_TEXTS[locale] ?? USER_SILENCE_TEXTS[AGENT_LOCALE_DEFAULT]
}

export function userSilencePrompt(
    locale: AgentLocale,
    attempt: number,
    profile: SessionProfile = 'counterpart',
): string {
    const prompts = textsFor(locale, profile).prompts
    const index = Math.min(Math.max(attempt, 1), prompts.length) - 1
    const text = prompts[index] ?? prompts[prompts.length - 1] ?? ''
    return resolvePrompt('silencePrompt', text, { profile, locale, attempt })
}

export function userSilenceEnd(locale: AgentLocale, profile: SessionProfile = 'counterpart'): string {
    return resolvePrompt('silenceEnd', textsFor(locale, profile).end, { profile, locale })
}
