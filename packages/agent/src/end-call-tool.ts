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

const outcomeSchema = z.enum(['deal', 'refusal', 'timeout'])

export function createEndCallTool(
    options: EndCallToolOptions,
): llm.FunctionTool<{ outcome: z.infer<typeof outcomeSchema> }, unknown, string> {
    return llm.tool({
        description: END_CALL_DESCRIPTION,
        parameters: z.object({
            outcome: outcomeSchema.describe('Why the call ends: deal, refusal, or timeout.'),
        }),
        execute: async ({ outcome }, { ctx }) => {
            // The model calls this in the same turn as its farewell, so that farewell
            // is still playing right now. Hanging up here would cut the client off
            // mid-word; wait for this turn's audio to finish first.
            try {
                await ctx.waitForPlayout()
            } catch (err) {
                log.warn('waiting for the farewell playout failed, ending anyway', {
                    session_id: options.sessionId,
                    error: err instanceof Error ? err.message : String(err),
                })
            }
            options.onEndCall(outcome)
            return 'ok'
        },
    })
}
