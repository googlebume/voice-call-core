import { resolvePrompt, type SessionProfile } from './prompts.js'
import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'
import { log } from './logger.js'
import type { AgentSessionConfig } from './session-config.js'
import type { PromptedSpeech } from './speech-prompt.js'
import type { TurnTracker } from './turn-tracker.js'

/**
 * Співрозмовник зник посеред розмови і повернувся. Жива людина на тому кінці дроту не вдала б, що
 * нічого не сталося: вона перепитала б, зробила зауваження або нагадала, що в неї мало часу.
 *
 * Тут немає готових реплік - і не має бути. Три завчені фрази, які ротуються, розкриваються
 * на другому ж поверненні і читаються як автовідповідач. Замість тексту агент отримує рамку
 * поведінки: факт, завдання, градус і заборони, - а слова щоразу добирає сам. Рамок на кожен
 * градус кілька, і вибираються вони випадково: два повернення поспіль з однаковим тоном не
 * мають дати однакову інструкцію.
 */

export type ResumeTone = 'mild' | 'annoyed' | 'pressed'

const ANNOYED_AFTER_SECONDS = 60
const PRESSED_AFTER_SECONDS = 180
/** Нижче цього часу до кінця розмови агент прямо каже, що часу майже не лишилось. */
const SHORT_ON_TIME_SECONDS = 120

export interface ResumeInstructionInput {
    tone: ResumeTone
    awaySeconds: number
    resumeCount: number
    previousLines: readonly string[]
    remainingSeconds: number
    locale?: AgentLocale
    profile?: SessionProfile
}

interface ResumeReactionOptions {
    sessionConfig: AgentSessionConfig
    sessionId: string
    deliverInstruction: (instruction: string) => Promise<unknown>
    promptSpeech: (instruction: string) => PromptedSpeech
    tracker: TurnTracker
}

export function createResumeReaction(options: ResumeReactionOptions): () => void {
    return (): void => {
        if (options.sessionConfig.history.length === 0) {
            log.info('resume without any history, staying silent', {
                session_id: options.sessionId,
            })
            return
        }
        if (options.sessionConfig.remainingSeconds <= 0) {
            return
        }
        const instruction = buildResumeInstruction({
            tone: resolveResumeTone(
                options.sessionConfig.awaySeconds,
                options.sessionConfig.resumeCount,
            ),
            awaySeconds: options.sessionConfig.awaySeconds,
            resumeCount: options.sessionConfig.resumeCount,
            previousLines: options.sessionConfig.previousResumeLines,
            remainingSeconds: options.sessionConfig.remainingSeconds,
            locale: options.sessionConfig.locale,
            profile: options.sessionConfig.profile,
        })
        log.info('resume reaction', {
            session_id: options.sessionId,
            resume_count: options.sessionConfig.resumeCount,
            away_seconds: options.sessionConfig.awaySeconds,
        })
        void options.deliverInstruction(instruction).catch((err: unknown) => {
            log.warn('resume instruction delivery rejected', {
                session_id: options.sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        })
        try {
            options.tracker.markNextAgentTurnAsResumeReaction()
            options.promptSpeech(instruction)
        } catch (err: unknown) {
            log.warn('resume reply generation failed', {
                session_id: options.sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        }
    }
}

/**
 * Друге і подальші повернення підвищують градус на щабель: двічі по пів хвилини - це вже не
 * «нічого страшного», навіть якщо кожна відлучка окремо коротка.
 */
export function resolveResumeTone(awaySeconds: number, resumeCount: number): ResumeTone {
    const base: ResumeTone =
        awaySeconds > PRESSED_AFTER_SECONDS
            ? 'pressed'
            : awaySeconds >= ANNOYED_AFTER_SECONDS
              ? 'annoyed'
              : 'mild'
    if (resumeCount <= 1) {
        return base
    }
    return escalate(base)
}

function escalate(tone: ResumeTone): ResumeTone {
    if (tone === 'mild') {
        return 'annoyed'
    }
    if (tone === 'annoyed') {
        return 'pressed'
    }
    return 'pressed'
}

export const TONE_FRAMES: Record<AgentLocale, Record<ResumeTone, readonly string[]>> = {
    uk: {
        mild: [
            'Ти легко здивований: співрозмовник пропав і раптом знову на лінії. Переконайся, що він на місці, і поверни розмову туди, де вона обірвалась.',
            'Ти сприймаєш паузу спокійно, але не мовчиш про неї: коротко відзнач, що його не було, і запитай, чи все гаразд.',
            'Ти трохи спантеличений раптовою тишею. Перепитай, чи він тебе чує, і чи є сенс говорити далі.',
        ],
        annoyed: [
            'Ти незадоволений: тебе кинули посеред розмови. Дай це зрозуміти стримано, без грубощів, і запитай, чи він взагалі зацікавлений продовжувати.',
            'Тебе зачепило, що довелося чекати. Скажи про це прямо, одним реченням, і поверни розмову до суті.',
            'Ти сприймаєш це як неповагу до свого часу. Познач це коротко і без образ - і одразу запитай, до чого ви домовляєтесь.',
        ],
        pressed: [
            'Ти на межі того, щоб завершити розмову: тебе змушували чекати, і часу в тебе майже не лишилось. Скажи це прямо і вимагай конкретики зараз.',
            'Терпіння вичерпується. Дай зрозуміти, що це вже не вперше, що твій час обмежений, і що далі говорити варто лише по суті.',
            'Ти роздратований і не приховуєш цього. Постав співрозмовника перед фактом: або зараз конкретна пропозиція, або розмова закінчена.',
        ],
    },
    en: {
        mild: [
            'You are slightly surprised: your interlocutor disappeared and is suddenly back on the line. Make sure they are there, and bring the conversation back to where it broke off.',
            'You take the pause calmly, but do not keep silent about it: briefly note their absence, and ask if everything is okay.',
            'You are a little baffled by the sudden silence. Ask if they can hear you, and if it makes sense to continue.',
        ],
        annoyed: [
            'You are dissatisfied: you were abandoned in the middle of a conversation. Make this understood with restraint, without rudeness, and ask if they are even interested in continuing.',
            'It annoyed you that you had to wait. State it plainly, in one sentence, and bring the conversation back to the point.',
            'You take this as disrespect for your time. Note it briefly without insults - and immediately ask what you are agreeing on.',
        ],
        pressed: [
            'You are on the verge of ending the conversation: you were kept waiting, and you have almost no time left. Say so directly and demand specifics now.',
            'Patience is running out. Make it clear that this is not the first time, that your time is limited, and that further talk is only worthwhile if it is to the point.',
            'You are irritated and do not hide it. Present the interlocutor with the fact: either a specific proposal now, or the conversation is over.',
        ],
    },
    fr: {
        mild: [
            "Tu es légèrement surpris : l'interlocuteur a disparu et est soudainement de retour en ligne. Assure-toi qu'il est bien là et ramène la conversation là où elle s'est interrompue.",
            'Tu prends la pause calmement, mais tu ne la passes pas sous silence : note brièvement son absence et demande si tout va bien.',
            'Tu es un peu déconcerté par ce silence soudain. Demande s’il t’entend et s’il est pertinent de continuer.',
        ],
        annoyed: [
            "Tu es mécontent : on t'a laissé en plein milieu d'une conversation. Fais-le comprendre avec retenue, sans impolitesse, et demande s'il souhaite vraiment continuer.",
            'Cela t’a contrarié de devoir attendre. Dis-le clairement, en une phrase, et ramène la conversation à l’essentiel.',
            'Tu perçois cela comme un manque de respect pour ton temps. Signale-le brièvement sans agressivité - et demande aussitôt sur quoi vous vous mettez d’accord.',
        ],
        pressed: [
            'Tu es sur le point de mettre fin à la conversation : on t’a fait attendre et tu n’as presque plus de temps. Dis-le directement et exige des détails concrets maintenant.',
            'La patience s’épuise. Fais comprendre que ce n’est pas la première fois, que ton temps est limité et qu’il ne vaut la peine de continuer que pour parler de l’essentiel.',
            'Tu es irrité et tu ne le caches pas. Mets ton interlocuteur devant le fait accompli : soit une proposition concrète maintenant, soit la conversation est terminée.',
        ],
    },
    de: {
        mild: [
            'Du bist leicht überrascht: Der Gesprächspartner war weg und ist plötzlich wieder in der Leitung. Vergewissere dich, dass er da ist, und führe das Gespräch dorthin zurück, wo es abbrach.',
            'Du nimmst die Pause gelassen, schweigst sie aber nicht tot: Bemerke kurz seine Abwesenheit und frage, ob alles in Ordnung ist.',
            'Du bist ein wenig verwirrt über die plötzliche Stille. Frage nach, ob er dich hört und ob es sinnvoll ist, weiterzusprechen.',
        ],
        annoyed: [
            'Du bist unzufrieden: Man hat dich mitten im Gespräch stehen lassen. Mach das zurückhaltend, ohne Unhöflichkeit deutlich und frage, ob überhaupt noch Interesse besteht, fortzufahren.',
            'Es hat dich geärgert, warten zu müssen. Sag das direkt in einem Satz und bringe das Gespräch zurück zum Wesentlichen.',
            'Du empfindest das als Respektlosigkeit gegenüber deiner Zeit. Halte das kurz und sachlich fest - und frage sofort, worauf ihr euch einigt.',
        ],
        pressed: [
            'Du bist kurz davor, das Gespräch zu beenden: Man hat dich warten lassen und du hast kaum noch Zeit. Sag das direkt und fordere jetzt Konkretes.',
            'Die Geduld geht zu Ende. Mach klar, dass dies nicht das erste Mal ist, dass deine Zeit begrenzt ist und es sich nur noch lohnt, zur Sache zu sprechen.',
            'Du bist gereizt und verbirgst es nicht. Stelle den Gesprächspartner vor vollendete Tatsachen: Entweder jetzt ein konkretes Angebot oder das Gespräch ist beendet.',
        ],
    },
    it: {
        mild: [
            'Sei leggermente sorpreso: l’interlocutore era sparito ed è improvvisamente di nuovo in linea. Assicurati che ci sia e riporta la conversazione al punto in cui si era interrotta.',
            'Accogli la pausa con calma, ma non la ignori: fai notare brevemente la sua assenza e chiedi se va tutto bene.',
            'Sei un po’ sconcertato dall’improvviso silenzio. Chiedi se ti sente e se ha senso continuare.',
        ],
        annoyed: [
            'Sei insoddisfatto: sei stato piantato in asso a metà conversazione. Fallo capire con compostezza, senza maleducazione, e chiedi se è davvero interessato a continuare.',
            'Ti ha infastidito dover aspettare. Dillo chiaramente, in una sola frase, e riporta la conversazione al punto centrale.',
            'Lo percepisci come una mancanza di rispetto per il tuo tempo. Segnalalo brevemente senza offendere - e chiedi subito a cosa state approdando.',
        ],
        pressed: [
            'Sei sul punto di chiudere la conversazione: ti hanno fatto aspettare e non hai quasi più tempo. Dillo direttamente ed esigi concretezza adesso.',
            'La pazienza sta finendo. Fai capire che non è la prima volta, che il tuo tempo è limitato e che vale la pena parlare solo se si va al sodo.',
            'Sei irritato e non lo nascondi. Metti l’interlocutore di fronte al fatto: o una proposta concreta adesso, o la conversazione è finita.',
        ],
    },
    es: {
        mild: [
            'Estás ligeramente sorprendido: tu interlocutor desapareció y de repente vuelve a estar en línea. Asegúrate de que esté ahí y retoma la conversación donde se cortó.',
            'Te tomas la pausa con calma, pero no te quedas callado: menciona brevemente su ausencia y pregunta si todo está bien.',
            'Estás un poco desconcertado por el repentino silencio. Pregunta si te escucha y si tiene sentido continuar.',
        ],
        annoyed: [
            'Estás insatisfecho: te dejaron colgado en medio de la conversación. Hazlo notar con moderación, sin groserías, y pregunta si realmente le interesa continuar.',
            'Te molestó tener que esperar. Dilo claramente, en una sola frase, y regresa la conversación a lo importante.',
            'Lo tomas como una falta de respeto a tu tiempo. Señálalo brevemente sin ofender - y pregunta de inmediato a qué acuerdo están llegando.',
        ],
        pressed: [
            'Estás al borde de terminar la conversación: te hicieron esperar y casi no te queda tiempo. Dilo directamente y exige cosas concretas ahora.',
            'La paciencia se agota. Deja claro que no es la primera vez, que tu tiempo es limitado y que solo vale la pena seguir si vamos al grano.',
            'Estás irritado y no lo ocultas. Pon a tu interlocutor ante los hechos: o una propuesta concreta ahora, o la conversación se acabó.',
        ],
    },
}

export const COMMON_RULES: Record<AgentLocale, readonly string[]> = {
    uk: [
        'Заговори першим, одразу, не чекаючи його репліки.',
        'Не вітайся заново - ви вже в розмові.',
        'Не називай цифрами, скільки хвилин чи секунд минуло.',
        'Одна репліка, максимум два речення.',
        'Не пояснюй, звідки ти це знаєш, і не згадуй жодних технічних деталей.',
        'Якщо за твоєю інструкцією ти питань не ставиш - не став ' +
            'їх і тут: те, що названо вище як питання, скажи твердженням і замовкни.',
    ],
    en: [
        'Speak first, immediately, without waiting for their remark.',
        'Do not greet again - you are already in the conversation.',
        'Do not name numbers for how many minutes or seconds have passed.',
        'One remark, maximum two sentences.',
        'Do not explain how you know this, and do not mention any technical details.',
        'If your instructions mean you ask no questions, do not ask ' +
            'any here either: say what is described above as a question as a statement, then stop.',
    ],
    fr: [
        'Parle en premier, immédiatement, sans attendre sa réplique.',
        'Ne dis pas bonjour à nouveau - vous êtes déjà en conversation.',
        'Ne mentionne pas en chiffres le nombre de minutes ou de secondes écoulées.',
        'Une seule réplique, deux phrases au maximum.',
        'N’explique pas comment tu le sais et ne mentionne aucun détail technique.',
        'Si, selon tes instructions, tu ne poses pas de questions et n’en poses ' +
            'aucune, n’en pose pas non plus ici : dis sous forme d’affirmation ce qui est décrit ' +
            'ci-dessus comme une question, puis arrête-toi.',
    ],
    de: [
        'Sprich zuerst, sofort, ohne auf seine Äußerung zu warten.',
        'Begrüße nicht noch einmal - ihr seid bereits im Gespräch.',
        'Nenne keine Zahlen darüber, wie viele Minuten oder Sekunden vergangen sind.',
        'Eine einzige Äußerung, maximal zwei Sätze.',
        'Erkläre nicht, woher du das weißt, und erwähne keinerlei technische Details.',
        'Wenn du nach deinen Anweisungen keine Fragen ' +
            'stellst, stelle auch hier keine: Sag das oben als Frage Beschriebene als Aussage und ' +
            'schweige dann.',
    ],
    it: [
        'Parla per primo, subito, senza aspettare la sua battuta.',
        'Non salutare di nuovo - siete già in conversazione.',
        'Non citare cifre su quanti minuti o secondi sono passati.',
        'Una sola battuta, massimo due frasi.',
        'Non spiegare come fai a saperlo e non menzionare dettagli tecnici.',
        'Se secondo le tue istruzioni non poni domande, ' +
            'non porne nemmeno qui: di’ come affermazione ciò che sopra è descritto come domanda, ' +
            'poi taci.',
    ],
    es: [
        'Habla primero, de inmediato, sin esperar su réplica.',
        'No vuelvas a saludar - ya están en la conversación.',
        'No menciones con números cuántos minutos o segundos han pasado.',
        'Una sola réplica, máximo dos oraciones.',
        'No expliques cómo lo sabes y no menciones ningún detalle técnico.',
        'Si según tus instrucciones no haces ' +
            'preguntas, tampoco las hagas aquí: di como afirmación lo que arriba se describe como ' +
            'pregunta, y luego calla.',
    ],
}

interface ContextPhrases {
    interlocutorReturned: string
    firstReturn: string
    nthReturn: (n: number) => string
    shortOnTime: string
    previousLinesIntro: string
}

const CONTEXT_PHRASES: Record<AgentLocale, ContextPhrases> = {
    uk: {
        interlocutorReturned: 'Співрозмовник щойно повернувся до розмови після того, як зник з неї.',
        firstReturn: 'Це перше його повернення за цю розмову.',
        nthReturn: (n: number) => `Це вже ${n}-те його повернення за цю розмову.`,
        shortOnTime: 'Часу на розмову лишилось зовсім мало - дай це відчути.',
        previousLinesIntro: 'Це ти вже казав, повертаючись до розмови раніше - скажи інакше, іншими словами:',
    },
    en: {
        interlocutorReturned: 'Your interlocutor just returned to the conversation after having disappeared.',
        firstReturn: 'This is his first return in this conversation.',
        nthReturn: (n: number) => `This is his return number ${n} in this conversation.`,
        shortOnTime: 'Very little time is left for the conversation - make that felt.',
        previousLinesIntro: 'You already said this when returning to the conversation earlier - say it differently, in other words:',
    },
    fr: {
        interlocutorReturned: 'L’interlocuteur vient de revenir dans la conversation après en avoir disparu.',
        firstReturn: 'C’est son premier retour dans cette conversation.',
        nthReturn: (n: number) => `C'est son ${n}e retour dans cette conversation.`,
        shortOnTime: 'Il reste très peu de temps pour la conversation - fais-le sentir.',
        previousLinesIntro: 'Tu as déjà dit cela en revenant dans la conversation précédemment - dis-le autrement, avec d’autres mots :',
    },
    de: {
        interlocutorReturned: 'Der Gesprächspartner ist gerade zum Gespräch zurückgekehrt, nachdem er verschwunden war.',
        firstReturn: 'Das ist seine erste Rückkehr in diesem Gespräch.',
        nthReturn: (n: number) => `Das ist seine ${n}. Rückkehr in diesem Gespräch.`,
        shortOnTime: 'Für das Gespräch bleibt nur noch sehr wenig Zeit - lass das spüren.',
        previousLinesIntro: 'Das hast du bereits gesagt, als du vorhin zum Gespräch zurückgekehrt bist - sag es anders, mit anderen Worten:',
    },
    it: {
        interlocutorReturned: 'L’interlocutore è appena tornato alla conversazione dopo essersi assentato.',
        firstReturn: 'È il suo primo ritorno in questa conversazione.',
        nthReturn: (n: number) => `È il suo ritorno numero ${n} in questa conversazione.`,
        shortOnTime: 'È rimasto pochissimo tempo per la conversazione - fallo percepire.',
        previousLinesIntro: 'Questo lo hai già detto tornando alla conversazione in precedenza - dillo diversamente, con altre parole:',
    },
    es: {
        interlocutorReturned: 'El interlocutor acaba de regresar a la conversación después de haber desaparecido.',
        firstReturn: 'Es su primer regreso en esta conversación.',
        nthReturn: (n: number) => `Es su regreso número ${n} en esta conversación.`,
        shortOnTime: 'Queda muy poco tiempo para la conversación - hazlo sentir.',
        previousLinesIntro: 'Esto ya lo dijiste al regresar a la conversación antes - dilo de otra manera, con otras palabras:',
    },
}

function assistantResume(input: ResumeInstructionInput): string {
    const lines = [
        'The person dropped off the call and has just come back. Speak first, right away: in one or two short,',
        'friendly sentences make sure they can hear you and pick the conversation up where it stopped. Do not',
        'greet them again, do not say how long they were away and do not mention any technical details.',
        'Speak the language of the conversation.',
    ]
    if (input.remainingSeconds > 0 && input.remainingSeconds < SHORT_ON_TIME_SECONDS) {
        lines.push('Very little time is left, so go straight to what matters most.')
    }
    if (input.previousLines.length > 0) {
        lines.push(
            'You have already said this when they came back earlier - use other words:',
            ...input.previousLines.map((line) => `- "${line}"`),
        )
    }
    return lines.join(' ')
}

export function buildResumeInstruction(
    input: ResumeInstructionInput,
    pick: (bound: number) => number = (bound) => Math.floor(Math.random() * bound),
    overrideLocale?: AgentLocale,
): string {
    const locale = overrideLocale ?? input.locale ?? AGENT_LOCALE_DEFAULT
    const profile = input.profile ?? 'counterpart'
    const context = { profile, locale, attempt: input.resumeCount, trigger: input.tone }
    if (profile !== 'counterpart') {
        return resolvePrompt('resume', assistantResume(input), context)
    }
    const toneFrames = TONE_FRAMES[locale] ?? TONE_FRAMES[AGENT_LOCALE_DEFAULT]
    const frames = toneFrames[input.tone]
    const index = Math.min(Math.max(pick(frames.length), 0), frames.length - 1)
    const ctx = CONTEXT_PHRASES[locale] ?? CONTEXT_PHRASES[AGENT_LOCALE_DEFAULT]
    const commonRules = COMMON_RULES[locale] ?? COMMON_RULES[AGENT_LOCALE_DEFAULT]

    const lines: string[] = [
        ctx.interlocutorReturned,
        input.resumeCount > 1 ? ctx.nthReturn(input.resumeCount) : ctx.firstReturn,
        frames[index] ?? frames[0] ?? '',
    ]

    if (input.remainingSeconds > 0 && input.remainingSeconds < SHORT_ON_TIME_SECONDS) {
        lines.push(ctx.shortOnTime)
    }

    lines.push(...commonRules)

    if (input.previousLines.length > 0) {
        lines.push(
            ctx.previousLinesIntro,
            ...input.previousLines.map((line) => `- «${line}»`),
        )
    }

    return resolvePrompt('resume', lines.join(' '), context)
}
