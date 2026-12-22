import { llm, voice } from '@livekit/agents'
import { ASSISTANT_NUDGES, resolvePrompt, type SessionProfile } from './prompts.js'
import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'
import { log } from './logger.js'
import type { PacingPhase } from './pacing.js'

export type NudgeTrigger = 'repetition' | 'question_variety' | 'pressure' | 'decision' | 'wrapup'

/**
 * Several wordings per trigger, rotated: a nudge repeated verbatim is itself a phrase the model
 * starts echoing, which is exactly the sameness these nudges exist to break.
 */
export const NUDGE_TEXTS: Record<AgentLocale, Record<NudgeTrigger, readonly string[]>> = {
    uk: {
        repetition: [
            'Ти щойно повторив свою попередню репліку майже дослівно. Скажи це інакше: інші слова, коротше, зміни градус.',
            'Це вже звучало майже тими самими словами. Переформулюй з нуля і не повторюй свою попередню репліку.',
            'Ти ходиш по колу. Візьми ту саму думку, але іншими словами і з іншого боку.',
        ],
        // Never phrase these as "ask something new": the difficulty level may forbid questions
        // altogether, and a nudge that demands one overrides the admin's setting.
        question_variety: [
            'Це питання ти в цій розмові вже ставив. Не повторюй його - або скажи це інакше, або взагалі не питай.',
            'Ти ходиш по тих самих питаннях. Прибери повтор: те саме можна сказати твердженням.',
            'Такий самий закид уже звучав. Не повторюй його дослівно.',
        ],
        pressure: ['Розвідка закінчена. Переходь до свого заперечення з картки, по одному за раз.'],
        decision: ['Час зводити до конкретики: що саме буде далі, хто що робить.'],
        wrapup: [
            'Розмова затягується. Доведи її до одного з фіналів і заверши дзвінок, як описано в інструкції.',
        ],
    },
    en: {
        repetition: [
            'You just repeated your previous remark almost verbatim. Say it differently: other words, shorter, change the tone.',
            'This already sounded in almost the same words. Rephrase from scratch and do not repeat your previous remark.',
            'You are going in circles. Take the same thought, but in different words and from another angle.',
        ],
        // Never phrase these as "ask something new": the difficulty level may forbid questions
        // altogether, and a nudge that demands one overrides the admin's setting.
        question_variety: [
            'You have already asked this question in this conversation. Do not repeat it - either say it differently or do not ask at all.',
            'You are going over the same questions. Remove the repetition: the same can be said as a statement.',
            'The same objection has already been raised. Do not repeat it verbatim.',
        ],
        pressure: ['Exploration is over. Move to your objection from the card, one at a time.'],
        decision: ['Time to get down to specifics: what exactly happens next, who does what.'],
        wrapup: [
            'The conversation is dragging on. Bring it to one of the endings and finish the call as described in the instructions.',
        ],
    },
    fr: {
        repetition: [
            "Tu viens de répéter ta réplique précédente presque mot pour mot. Dis-le autrement : d'autres mots, plus court, change de ton.",
            'Cela a déjà été dit presque avec les mêmes mots. Reformule à partir de zéro et ne répète pas ta réplique précédente.',
            'Tu tournes en rond. Reprends la même idée, mais avec d’autres mots et sous un autre angle.',
        ],
        // Never phrase these as "ask something new": the difficulty level may forbid questions
        // altogether, and a nudge that demands one overrides the admin's setting.
        question_variety: [
            'Tu as déjà posé cette question dans cette conversation. Ne la répète pas : soit dis-le autrement, soit ne pose pas de question du tout.',
            'Tu tournes autour des mêmes questions. Évite la répétition : la même chose peut être dite sous forme d’affirmation.',
            'La même objection a déjà été soulevée. Ne la répète pas mot pour mot.',
        ],
        pressure: ['La découverte est terminée. Passe à ton objection de la fiche, une par une.'],
        decision: ['Il est temps de passer au concret : que se passe-t-il exactement ensuite, qui fait quoi.'],
        wrapup: [
            'La conversation s’éternise. Mène-la vers l’une des conclusions et termine l’appel comme décrit dans les instructions.',
        ],
    },
    de: {
        repetition: [
            'Du hast deine vorherige Äußerung fast wortwörtlich wiederholt. Sag es anders: andere Worte, kürzer, ändere den Ton.',
            'Das klang bereits fast mit denselben Worten. Formuliere es von Grund auf neu und wiederhole deine vorherige Äußerung nicht.',
            'Du drehst dich im Kreis. Nimm denselben Gedanken, aber mit anderen Worten und aus einem anderen Blickwinkel.',
        ],
        // Never phrase these as "ask something new": the difficulty level may forbid questions
        // altogether, and a nudge that demands one overrides the admin's setting.
        question_variety: [
            'Diese Frage hast du in diesem Gespräch bereits gestellt. Wiederhole sie nicht: Entweder sag es anders oder frage gar nicht.',
            'Du bewegst dich bei denselben Fragen. Vermeide die Wiederholung: Dasselbe kann als Aussage formuliert werden.',
            'Derselbe Einwand wurde bereits vorgebracht. Wiederhole ihn nicht wortwörtlich.',
        ],
        pressure: ['Die Erkundung ist vorbei. Gehe zu deinem Einwand auf der Karte über, einen nach dem anderen.'],
        decision: ['Zeit für Konkretes: Was genau passiert als Nächstes, wer macht was.'],
        wrapup: [
            'Das Gespräch zieht sich hin. Führe es zu einem der Abschlüsse und beende das Telefonat wie in der Anleitung beschrieben.',
        ],
    },
    it: {
        repetition: [
            'Hai appena ripetuto la tua battuta precedente quasi parola per parola. Dillo diversamente: altre parole, più breve, cambia tono.',
            'È già stato detto quasi con le stesse parole. Riformula da zero e non ripetere la tua battuta precedente.',
            'Stai girando in tondo. Prendi lo stesso pensiero, ma con altre parole e da un’altra angolazione.',
        ],
        // Never phrase these as "ask something new": the difficulty level may forbid questions
        // altogether, and a nudge that demands one overrides the admin's setting.
        question_variety: [
            'Hai già fatto questa domanda in questa conversazione. Non ripeterla: o dillo diversamente, o non chiedere affatto.',
            'Stai tornando sulle stesse domande. Elimina la ripetizione: la stessa cosa può essere detta come un’affermazione.',
            'La stessa obiezione è già stata sollevata. Non ripeterla parola per parola.',
        ],
        pressure: ['L’esplorazione è terminata. Passa alla tua obiezione dalla scheda, una alla volta.'],
        decision: ['È ora di passare al concreto: cosa succede esattamente dopo, chi fa cosa.'],
        wrapup: [
            'La conversazione si sta protraendo. Portala a una delle conclusioni e termina la chiamata come descritto nelle istruzioni.',
        ],
    },
    es: {
        repetition: [
            'Acabas de repetir tu réplica anterior casi palabra por palabra. Dilo de otra manera: otras palabras, más corto, cambia el tono.',
            'Esto ya sonó casi con las mismas palabras. Reformúlalo desde cero y no repitas tu réplica anterior.',
            'Estás dando vueltas en círculos. Toma la misma idea, pero con otras palabras y desde otro ángulo.',
        ],
        // Never phrase these as "ask something new": the difficulty level may forbid questions
        // altogether, and a nudge that demands one overrides the admin's setting.
        question_variety: [
            'Ya hiciste esta pregunta en esta conversación. No la repitas: o dilo de otra manera, o no preguntes nada.',
            'Estás rondando las mismas preguntas. Elimina la repetición: lo mismo se puede decir como una afirmación.',
            'La misma objeción ya fue planteada. No la repitas palabra por palabra.',
        ],
        pressure: ['La exploración ha terminado. Pasa a tu objeción de la tarjeta, una a la vez.'],
        decision: ['Es hora de concretar: qué pasará exactamente después, quién hace qué.'],
        wrapup: [
            'La conversación se está alargando. Llévala a uno de los finales y termina la llamada como se describe en las instrucciones.',
        ],
    },
}

const INSTRUCTION_HEADINGS: Record<AgentLocale, string> = {
    uk: 'Поточна вказівка',
    en: 'Current instruction',
    fr: 'Consigne actuelle',
    de: 'Aktuelle Anweisung',
    it: 'Istruzione corrente',
    es: 'Instrucción actual',
}

const MIN_INTERVAL_MS = 45_000
const MAX_NUDGES = 6

/**
 * Variety nudges keep their own budget instead of drawing on MAX_NUDGES: a chatty agent can
 * repeat itself many times, and letting that starve the pacing nudges would cost the call its
 * wrap-up - the one nudge that actually ends the session.
 */
const VARIETY_TRIGGERS: ReadonlySet<NudgeTrigger> = new Set(['repetition', 'question_variety'])
const MAX_VARIETY_NUDGES = 4

export function pacingPhaseToNudge(phase: PacingPhase): NudgeTrigger | null {
    if (phase === 'pressure') {
        return 'pressure'
    }
    if (phase === 'decision') {
        return 'decision'
    }
    if (phase === 'wrapup') {
        return 'wrapup'
    }
    return null
}

export function createNudgeDeliverer(
    agent: voice.Agent,
    baseInstructions: string,
    locale: AgentLocale,
    contextOnlyDelivery: boolean,
): (text: string) => Promise<void> {
    if (!contextOnlyDelivery) {
        let skippedLogged = false
        return async (): Promise<void> => {
            if (!skippedLogged) {
                skippedLogged = true
                log.info('context-only instructions are skipped for this realtime provider')
            }
        }
    }
    let deliveryUnavailableLogged = false

    return async (text: string): Promise<void> => {
        try {
            const copy = agent.chatCtx.copy()
            copy.addMessage({
                role: 'developer',
                content: text,
            })
            await agent.updateChatCtx(copy)
            return
        } catch (chatErr) {
            log.warn('nudge chat context delivery failed, trying instructions fallback', {
                error: chatErr instanceof Error ? chatErr.message : String(chatErr),
            })
        }

        try {
            const model = agent.llm
            if (model instanceof llm.RealtimeModel) {
                const heading = INSTRUCTION_HEADINGS[locale] ?? INSTRUCTION_HEADINGS[AGENT_LOCALE_DEFAULT]
                const updated = `${baseInstructions}\n\n## ${heading}\n${text}`
                await model.session().updateInstructions(updated)
                return
            }
        } catch (instructionsErr) {
            log.warn('nudge instructions delivery failed', {
                error: instructionsErr instanceof Error ? instructionsErr.message : String(instructionsErr),
            })
        }

        if (!deliveryUnavailableLogged) {
            deliveryUnavailableLogged = true
            log.warn('nudge delivery unavailable')
        }
    }
}

export class Nudger {
    private lastNudgeAtMs = 0
    private nudgeCount = 0
    private varietyCount = 0
    private lastTrigger: NudgeTrigger | null = null
    private readonly sent = new Map<NudgeTrigger, number>()
    private readonly deliver: (text: string) => Promise<void>
    private readonly locale: AgentLocale
    private readonly now: () => number

    constructor(
        deliver: (text: string) => Promise<void>,
        localeOrNow: AgentLocale | (() => number) = AGENT_LOCALE_DEFAULT,
        now: () => number = Date.now,
        private readonly profile: SessionProfile = 'counterpart',
    ) {
        this.deliver = deliver
        if (typeof localeOrNow === 'function') {
            this.locale = AGENT_LOCALE_DEFAULT
            this.now = localeOrNow
        } else {
            this.locale = localeOrNow
            this.now = now
        }
    }

    nudge(trigger: NudgeTrigger): void {
        if (trigger === 'wrapup' && this.lastTrigger === 'wrapup') {
            return
        }
        const now = this.now()
        if (now - this.lastNudgeAtMs < MIN_INTERVAL_MS) {
            return
        }
        const isVariety = VARIETY_TRIGGERS.has(trigger)
        if (isVariety ? this.varietyCount >= MAX_VARIETY_NUDGES : this.nudgeCount >= MAX_NUDGES) {
            return
        }

        // An empty text switches the trigger off, and must not use up the interval of the next one.
        const text = this.nextText(trigger)
        if (text === '') {
            return
        }

        this.lastNudgeAtMs = now
        this.lastTrigger = trigger
        if (isVariety) {
            this.varietyCount += 1
        } else {
            this.nudgeCount += 1
        }

        void this.deliver(text).catch((err: unknown) => {
            log.warn('nudge delivery rejected', {
                trigger,
                error: err instanceof Error ? err.message : String(err),
            })
        })
    }

    /** Walks the trigger's wordings in order, wrapping around once they run out. */
    private nextText(trigger: NudgeTrigger): string {
        const localeTexts = NUDGE_TEXTS[this.locale] ?? NUDGE_TEXTS[AGENT_LOCALE_DEFAULT]
        const variants =
            this.profile === 'counterpart' ? localeTexts[trigger] : (ASSISTANT_NUDGES[trigger] ?? [])
        const index = this.sent.get(trigger) ?? 0
        this.sent.set(trigger, index + 1)
        const text = variants[index % variants.length] ?? variants[0] ?? ''
        return resolvePrompt('nudge', text, {
            profile: this.profile,
            locale: this.locale,
            trigger,
            attempt: index + 1,
        })
    }
}
