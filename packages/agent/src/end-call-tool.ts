import { llm, voice } from '@livekit/agents'
import { z } from 'zod'
import type { HangupRequest } from './early-hangup.js'
import { endCallOutcomesFor, type EndCallOutcome, type OutcomeOption } from './end-marker.js'
import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'
import { log } from './logger.js'
import { resolvePrompt, type SessionProfile } from './prompts.js'

export interface EndCallToolOptions {
    sessionId: string
    locale?: AgentLocale
    /** Picks the outcomes the model may end with; an interview has its own two. */
    profile?: SessionProfile
    /** The host's own outcomes; empty means the defaults of the profile. */
    outcomes?: readonly OutcomeOption[]
    /**
     * Answers whether the call actually ends. A hangup called before the call's hard floor is
     * turned down, and the model has to learn that from the tool result - otherwise it says
     * goodbye once and then sits in silence waiting for a call that never ended.
     */
    onEndCall: (outcome: EndCallOutcome) => HangupRequest | void
    finishInterruptedFarewell?: boolean
    isPaused?: () => boolean
}

const END_CALL_DESCRIPTION =
    'End the call. Call this only after your spoken reply is already said out loud, in the ' +
    'same turn as that reply. This is a silent system action: never say, spell out or write ' +
    'the function name, its arguments or any other marker - the other person cannot hear or ' +
    'see it.'

// Delivered when the user talked over the goodbye. That is the norm when the
// call ends over an insult: the user keeps going, the VAD cuts the agent off
// mid-word, and the last thing the user hears is half a sentence.
export const UNFINISHED_CLOSING_INSTRUCTIONS: Record<AgentLocale, string> = {
    uk:
        'Тебе перебили посеред прощання. Договори його: одне коротке речення у своїй ролі, ' +
        'без нових аргументів і без питань. Промовляй лише живу репліку - ніяких назв функцій, ' +
        'службових слів, маркерів чи коду вголос.',
    en:
        'You were interrupted in the middle of saying goodbye. Finish it: one short sentence in your role, ' +
        'without new arguments and without questions. Speak only a natural remark - no function names, ' +
        'service words, markers or code out loud.',
    fr:
        'Tu as été interrompu au milieu de tes adieux. Termine-les : une courte phrase dans ton rôle, ' +
        'sans nouveaux arguments et sans questions. Prononce uniquement une réplique naturelle - pas ' +
        'de noms de fonctions, de mots de service, de marqueurs ou de code à voix haute.',
    de:
        'Du wurdest mitten im Abschied unterbrochen. Sprich ihn zu Ende: ein kurzer Satz in deiner Rolle, ' +
        'ohne neue Argumente und ohne Fragen. Sprich nur eine natürliche Äußerung - keine Funktionsnamen, ' +
        'Dienstwörter, Markierungen oder Code laut aussprechen.',
    it:
        'Sei stato interrotto nel bel mezzo dei saluti. Concludili: una breve frase nel tuo ruolo, ' +
        'senza nuove argomentazioni e senza domande. Pronuncia solo una battuta naturale - nessun nome di ' +
        'funzione, parola di servizio, marcatore o codice ad alta voce.',
    es:
        'Te interrumpieron en medio de la despedida. Termínala: una frase corta en tu rol, sin nuevos ' +
        'argumentos y sin preguntas. Pronuncia solo una réplica natural - nada de nombres de funciones, ' +
        'palabras de servicio, marcadores o código en voz alta.',
}

// Returned to the model when the hangup is refused. Phrased as the agent's own situation, not
// as a rule from the platform: the agent must never tell the user it "cannot" hang up.
export const HANGUP_DEFERRED_REPLY: Record<AgentLocale, string> = {
    uk:
        'Дзвінок НЕ завершено - розмова триває. Не прощайся вдруге і не повторюй попередню репліку: ' +
        'залишайся в ролі й дотисни своє питання по суті.',
    en:
        'The call is NOT ended - the conversation continues. Do not say goodbye a second time and do not ' +
        'repeat your previous remark: stay in character and push your essential question.',
    fr:
        'L’appel n’est PAS terminé - la conversation continue. Ne dis pas au revoir une deuxième fois et ' +
        'ne répète pas ta réplique précédente : reste dans ton rôle et insiste sur ta question de fond.',
    de:
        'Das Telefonat ist NICHT beendet - das Gespräch läuft weiter. Verabschiede dich nicht ein zweites Mal ' +
        'und wiederhole nicht deine vorherige Äußerung: Bleibe in deiner Rolle und bring deine Kernfrage vor.',
    it:
        'La chiamata NON è terminata - la conversazione continua. Non salutare una seconda volta e non ' +
        'ripetere la battuta precedente: rimani nel personaggio e insisti sulla tua domanda fondamentale.',
    es:
        'La llamada NO ha terminado - la conversación continúa. No te despidas por segunda vez y no ' +
        'repitas tu réplica anterior: permanece en tu rol e insiste en tu pregunta de fondo.',
}

// Nothing here may keep the call alive indefinitely: if a playout never settles,
// the hangup still has to happen.
const PLAYOUT_TIMEOUT_MS = 20_000

// The enum keeps the model to the outcomes the session knows; the descriptions tell it when each applies.
function outcomeSchema(outcomes: readonly OutcomeOption[]): z.ZodType<string> {
    const ids = outcomes.map((outcome) => outcome.id)
    const described = outcomes
        .map((outcome) => (outcome.description === '' ? outcome.id : `${outcome.id}: ${outcome.description}`))
        .join('. ')
    return z.enum(ids as [string, ...string[]]).describe(`Why the call ends. ${described}.`)
}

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
): llm.AnonFunctionTool<{ outcome: string }, unknown, string> {
    const locale = options.locale ?? AGENT_LOCALE_DEFAULT
    const profile = options.profile ?? 'counterpart'
    const unfinishedInstructions = resolvePrompt(
        'unfinishedFarewell',
        UNFINISHED_CLOSING_INSTRUCTIONS[locale] ?? UNFINISHED_CLOSING_INSTRUCTIONS[AGENT_LOCALE_DEFAULT],
        { profile, locale },
    )
    const hangupDeferredReply = resolvePrompt(
        'hangupDeferred',
        profile === 'counterpart'
            ? (HANGUP_DEFERRED_REPLY[locale] ?? HANGUP_DEFERRED_REPLY[AGENT_LOCALE_DEFAULT])
            : 'The call is NOT ended - the conversation continues. Do not say goodbye again: go on helping the person.',
        { profile, locale },
    )

    return llm.tool({
        description: END_CALL_DESCRIPTION,
        parameters: z.object({
            outcome: outcomeSchema(endCallOutcomesFor(profile, options.outcomes)),
        }),
        execute: async ({ outcome }, { ctx }) => {
            // The model calls this in the same turn as its goodbye, so that goodbye is
            // still playing right now. Hanging up here would cut the agent off mid-word.
            await playedOut(ctx.waitForPlayout(), options.sessionId, 'farewell')

            if (
                ctx.speechHandle.interrupted &&
                options.finishInterruptedFarewell !== false &&
                options.isPaused?.() !== true
            ) {
                log.info('farewell was interrupted, finishing it before the hangup', {
                    session_id: options.sessionId,
                    outcome,
                })
                const closing = ctx.session.generateReply({
                    instructions: unfinishedInstructions,
                    allowInterruptions: false,
                    toolChoice: 'none',
                })
                await playedOut(closing.waitForPlayout(), options.sessionId, 'closing')
            }

            if (options.onEndCall(outcome) === 'deferred') {
                log.info('hangup deferred, the call carries on', {
                    session_id: options.sessionId,
                    outcome,
                })
                return hangupDeferredReply
            }
            throw new voice.StopResponse()
        },
    })
}
