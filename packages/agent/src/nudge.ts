import { llm, voice } from '@livekit/agents'
import { log } from './logger.js'
import type { PacingPhase } from './pacing.js'

export type NudgeTrigger = 'repetition' | 'question_variety' | 'pressure' | 'decision' | 'wrapup'

/**
 * Several wordings per trigger, rotated: a nudge repeated verbatim is itself a phrase the model
 * starts echoing, which is exactly the sameness these nudges exist to break.
 */
const NUDGE_TEXTS: Record<NudgeTrigger, readonly string[]> = {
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
}

const MIN_INTERVAL_MS = 45_000
const MAX_NUDGES = 6

/**
 * Variety nudges keep their own budget instead of drawing on MAX_NUDGES: a chatty client can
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
): (text: string) => Promise<void> {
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
                const updated = `${baseInstructions}\n\n## Поточна вказівка\n${text}`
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
    private readonly now: () => number

    constructor(deliver: (text: string) => Promise<void>, now: () => number = Date.now) {
        this.deliver = deliver
        this.now = now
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

        this.lastNudgeAtMs = now
        this.lastTrigger = trigger
        if (isVariety) {
            this.varietyCount += 1
        } else {
            this.nudgeCount += 1
        }

        void this.deliver(this.nextText(trigger)).catch((err: unknown) => {
            log.warn('nudge delivery rejected', {
                trigger,
                error: err instanceof Error ? err.message : String(err),
            })
        })
    }

    /** Walks the trigger's wordings in order, wrapping around once they run out. */
    private nextText(trigger: NudgeTrigger): string {
        const variants = NUDGE_TEXTS[trigger]
        const index = this.sent.get(trigger) ?? 0
        this.sent.set(trigger, index + 1)
        return variants[index % variants.length] ?? variants[0] ?? ''
    }
}
