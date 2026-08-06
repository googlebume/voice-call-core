import { llm } from '@livekit/agents'
import { z } from 'zod'
import type { EndCallOutcome } from './end-marker.js'

export interface EndCallToolOptions {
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
        execute: async ({ outcome }) => {
            options.onEndCall(outcome)
            return 'ok'
        },
    })
}
