import { llm } from '@livekit/agents'
import { z } from 'zod'
import type { EndCallOutcome } from './end-marker.js'
import { log } from './logger.js'

export interface EndCallToolOptions {
    sessionId: string
    onEndCall: (outcome: EndCallOutcome) => void
}

const END_CALL_DESCRIPTION =
    'End the call. Call this only after your spoken reply is already said out loud, in the ' +
    'same turn as that reply. This is a silent system action: never say, spell out or write ' +
    'the function name, its arguments or any other marker - the other person cannot hear or ' +
    'see it.'

// Delivered when the manager talked over the goodbye. That is the norm when the
// call ends over an insult: the manager keeps going, the VAD cuts the client off
// mid-word, and the last thing the manager hears is half a sentence.
const UNFINISHED_CLOSING_INSTRUCTIONS =
    'Тебе перебили посеред прощання. Договори його: одне коротке речення у своїй ролі, ' +
    'без нових аргументів і без питань. Промовляй лише живу репліку - ніяких назв функцій, ' +
    'службових слів, маркерів чи коду вголос.'

// Nothing here may keep the call alive indefinitely: if a playout never settles,
// the hangup still has to happen.
const PLAYOUT_TIMEOUT_MS = 20_000

const outcomeSchema = z.enum(['deal', 'refusal', 'timeout'])

async function playedOut(playout: Promise<void>, sessionId: string, stage: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const settled = playout.catch((err: unknown) => {
        log.warn('waiting for the playout failed, ending anyway', {
            session_id: sessionId,
            stage,
            error: err instanceof Error ? err.message : String(err),
        })
    })
    const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
            log.warn('playout wait timed out, ending anyway', { session_id: sessionId, stage })
            resolve()
        }, PLAYOUT_TIMEOUT_MS)
    })

    try {
        await Promise.race([settled, timeout])
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer)
        }
    }
}

export function createEndCallTool(
    options: EndCallToolOptions,
): llm.FunctionTool<{ outcome: z.infer<typeof outcomeSchema> }, unknown, string> {
    return llm.tool({
        description: END_CALL_DESCRIPTION,
        parameters: z.object({
            outcome: outcomeSchema.describe('Why the call ends: deal, refusal, or timeout.'),
        }),
        execute: async ({ outcome }, { ctx }) => {
            // The model calls this in the same turn as its goodbye, so that goodbye is
            // still playing right now. Hanging up here would cut the client off mid-word.
            await playedOut(ctx.waitForPlayout(), options.sessionId, 'farewell')

            if (ctx.speechHandle.interrupted) {
                log.info('farewell was interrupted, finishing it before the hangup', {
                    session_id: options.sessionId,
                    outcome,
                })
                const closing = ctx.session.generateReply({
                    instructions: UNFINISHED_CLOSING_INSTRUCTIONS,
                    allowInterruptions: false,
                    toolChoice: 'none',
                })
                await playedOut(closing.waitForPlayout(), options.sessionId, 'closing')
            }

            options.onEndCall(outcome)
            return 'ok'
        },
    })
}
