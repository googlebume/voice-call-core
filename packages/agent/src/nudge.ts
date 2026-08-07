import { llm, voice } from '@livekit/agents'
import { log } from './logger.js'
import type { PacingPhase } from './pacing.js'

export type NudgeTrigger = 'repetition' | 'pressure' | 'decision' | 'wrapup'

const NUDGE_TEXTS: Record<NudgeTrigger, string> = {
    repetition:
        'Ти щойно повторив свою попередню репліку майже дослівно. Скажи це інакше: інші слова, коротше, зміни градус.',
    pressure: 'Розвідка закінчена. Переходь до свого заперечення з картки, по одному за раз.',
    decision: 'Час зводити до конкретики: що саме буде далі, хто що робить.',
    wrapup: 'Розмова затягується. Доведи її до одного з фіналів і заверши дзвінок, як описано в інструкції.',
}

const MIN_INTERVAL_MS = 45_000
const MAX_NUDGES = 6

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
    private lastTrigger: NudgeTrigger | null = null
    private readonly deliver: (text: string) => Promise<void>

    constructor(deliver: (text: string) => Promise<void>) {
        this.deliver = deliver
    }

    nudge(trigger: NudgeTrigger): void {
        if (trigger === 'wrapup' && this.lastTrigger === 'wrapup') {
            return
        }
        const now = Date.now()
        if (now - this.lastNudgeAtMs < MIN_INTERVAL_MS) {
            return
        }
        if (this.nudgeCount >= MAX_NUDGES) {
            return
        }

        this.lastNudgeAtMs = now
        this.nudgeCount += 1
        this.lastTrigger = trigger
        void this.deliver(NUDGE_TEXTS[trigger]).catch((err: unknown) => {
            log.warn('nudge delivery rejected', {
                trigger,
                error: err instanceof Error ? err.message : String(err),
            })
        })
    }
}
