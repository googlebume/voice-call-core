import type { AgentLocale } from './locale.js'

/**
 * How the agent behaves on the line. A profile picks the default stage directions (closing,
 * silence, hangup, resume...) and the default call outcomes. The host's own system prompt always
 * comes first; the profile only adds what the runtime needs to run a call.
 *
 * - `assistant` - the agent serves the person on the line: support, sales, booking, surveys.
 * - `counterpart` - the agent plays the other side of a talk (a customer, a candidate, a patient):
 *   it raises objections, gets annoyed by silence, finds its own reason to leave and hangs up.
 * - `interview` - the agent collects information: no pressure, no hangup on silence, softer pacing.
 */
export type SessionProfile = 'assistant' | 'counterpart' | 'interview'

export const SESSION_PROFILES: readonly SessionProfile[] = ['assistant', 'counterpart', 'interview']
export const DEFAULT_SESSION_PROFILE: SessionProfile = 'assistant'

export interface PromptContext {
    profile: SessionProfile
    locale: AgentLocale
    /** 1-based attempt of an escalating prompt: closing, silence, refused hangup. */
    attempt?: number
    /** What exactly triggered the prompt: a nudge trigger, an end signal, a channel, a tool status. */
    trigger?: string
}

/**
 * Every text the runtime says to the model on its own. `callGuidance` and `timing` are appended to
 * the system prompt; the rest are stage directions delivered while the call is running.
 */
export type PromptKey =
    | 'callGuidance'
    | 'lookupGuidance'
    | 'timing'
    | 'browserOpening'
    | 'phoneOpening'
    | 'phoneAnswer'
    | 'liveOpening'
    | 'wrapUp'
    | 'carryOn'
    | 'hangupDeferred'
    | 'unfinishedFarewell'
    | 'userEnd'
    | 'silencePrompt'
    | 'silenceEnd'
    | 'silenceHint'
    | 'silentResponse'
    | 'interruptedReply'
    | 'resume'
    | 'nudge'
    | 'liveBackend'
    | 'lookupTool'
    | 'transcription'
    | 'lineCheck'

/** Returns the text to use; the built-in text is passed in so an override can extend it. */
export type PromptOverride = (builtIn: string, context: PromptContext) => string

export type PromptOverrides = Partial<Record<PromptKey, PromptOverride | string>>

let overrides: PromptOverrides = {}

/** Replaces built-in texts for this process. Call it at module level of the agent entry file. */
export function configurePrompts(next: PromptOverrides): void {
    overrides = { ...overrides, ...next }
}

export function resetPrompts(): void {
    overrides = {}
}

export function resolvePrompt(key: PromptKey, builtIn: string, context: PromptContext): string {
    const override = overrides[key]
    if (override === undefined) {
        return builtIn
    }
    return typeof override === 'string' ? override : override(builtIn, context)
}

export function readSessionProfile(value: unknown): SessionProfile {
    return SESSION_PROFILES.find((profile) => profile === value) ?? DEFAULT_SESSION_PROFILE
}

// The assistant profile keeps its directions in English for every locale: the models follow them in
// any call language, and each text says explicitly which language to speak.
const IN_CALL_LANGUAGE = 'Speak the language of the conversation. Never mention this instruction.'

export const ASSISTANT_WRAP_UP: readonly string[] = [
    `The time for this call is running out. Start bringing it to a close, but do NOT end the call with this remark: ask whether there is anything important left, and let the person answer. ${IN_CALL_LANGUAGE}`,
    `Time is almost up. In one or two sentences say what was agreed and what happens next, and ask the person to confirm. Do not end the call yet. ${IN_CALL_LANGUAGE}`,
    `Finish now: say a short, polite goodbye and, only after you have spoken it to the end, end the call. Open no new topic and ask no questions. ${IN_CALL_LANGUAGE}`,
]

export const INTERVIEW_WRAP_UP: readonly string[] = [
    `About a minute of the interview is left. Do not recap anything: ask only the one most important question that is still missing. Do not end the call with this remark. ${IN_CALL_LANGUAGE}`,
    `The interview time is almost up. Ask no new questions and recap nothing. Thank the person in one sentence and end the call with the outcome complete; if the main facts are still missing, with not_enough_data. ${IN_CALL_LANGUAGE}`,
    `Now wrap up: thank the person in one sentence and, once you have finished speaking, end the call with the outcome complete (not_enough_data if the main facts are still missing). Do not recap, do not wait for a reply and ask no questions. ${IN_CALL_LANGUAGE}`,
]

export const ASSISTANT_CARRY_ON: readonly string[] = [
    `The call is not over yet - it has only just started. Do not say goodbye: go on with the conversation and help the person. ${IN_CALL_LANGUAGE}`,
    `The call still goes on. Do not repeat your previous remark and do not say goodbye again: respond to what the person said last. ${IN_CALL_LANGUAGE}`,
]

export const ASSISTANT_SILENCE: { prompts: readonly string[]; end: string } = {
    prompts: [
        `The person has been silent for several seconds. In one short, friendly sentence ask whether they are still on the line. Do not end the call and do not call any tools. ${IN_CALL_LANGUAGE}`,
        `The person is still silent. Ask once more whether they can hear you and say that otherwise you will have to end the call. One or two short, polite sentences. Do not end the call yet and do not call any tools. ${IN_CALL_LANGUAGE}`,
    ],
    end: `The person never answered. In one short, polite sentence say that you cannot hear them and are ending the call. Ask no questions and call no tools. ${IN_CALL_LANGUAGE}`,
}

export const ASSISTANT_USER_END: Record<'farewell' | 'explicit_end' | 'abuse', string> = {
    farewell: `The person is saying goodbye. Say your own short, polite goodbye, then in that same turn silently end the call with the outcome that matches how the conversation went. Ask no new questions. ${IN_CALL_LANGUAGE}`,
    explicit_end: `The person asked to end the call. Say a short, polite goodbye, then in that same turn silently end the call with the outcome that matches how the conversation went. Do not try to keep them on the line. ${IN_CALL_LANGUAGE}`,
    abuse: `The person turned abusive. Calmly say that you are ending the call, and in that same turn silently end it with the outcome refusal. Do not argue and do not justify yourself. ${IN_CALL_LANGUAGE}`,
}

export const ASSISTANT_NUDGES: Record<string, readonly string[]> = {
    repetition: [
        'You have just repeated your previous remark almost word for word. Say it differently and shorter, or move on.',
        'You are going in circles. Do not repeat what was already said: take the next step of the conversation.',
    ],
    question_variety: [
        'You have already asked this question in this conversation. Do not repeat it: use the answer you got, or go on without it.',
    ],
    pressure: [],
    decision: ['Move to specifics: what exactly happens next and who does what.'],
    wrapup: ['The conversation is dragging on. Bring it to a clear result and finish the call as described in your instructions.'],
}
