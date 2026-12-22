import type { AgentLocale } from './locale.js'
import { AGENT_LOCALE_DEFAULT } from './locale.js'
import { resolvePrompt, type SessionProfile } from './prompts.js'

const ADDRESSING_GUIDANCE = `
## How to address the other person
If the person's name is present anywhere in this context, use that actual name when directly addressing them. Never use a role label ("user", "customer", "manager") as a form of address. The name in this context may be a full name. Address the person by their given name alone - never read out the surname or the full name as a form of address. Always inflect that name for the grammatical case the sentence requires in the language you are speaking. In Ukrainian, direct address takes the vocative case (Сергій → Сергію, Олена → Олено, Ігор → Ігоре, Наталія → Наталіє, Андрій → Андрію, Юлія → Юліє); other positions take the case the verb or preposition governs. Never leave a name in the dictionary form inside a sentence that needs a different case. If you are not certain how to inflect the name, do not guess a distorted form: build the sentence without a direct address instead. Never pronounce a patronymic or surname that is not present in this context. Vary naturally between their name, an appropriate polite salutation, pronouns, and sentences without a direct address. Do not repeat the name in every reply.
`

const SILENT_TOOL_RULE =
    'The tool is silent: never say or write its name, its arguments, brackets or any code. Never trigger it after an ordinary reply: your immediately preceding spoken line must itself clearly be a goodbye.'

const ENDING_GUIDANCE: Record<SessionProfile, string> = {
    counterpart: `
## Ending the call
When the conversation reaches a clear agreement, a definite refusal, the other person explicitly asks to end the call, or becomes rude or insulting, end the call yourself. First say one short, natural farewell in character, then trigger the silent call-ending tool in that same turn with the matching outcome. ${SILENT_TOOL_RULE} A goodbye or a direct request to end is a signal to say your own goodbye, not permission to hang up mid-reply. Do not keep negotiating after a clear endpoint. This applies even before a planned minimum duration when the other person is rude or insulting.
`,
    assistant: `
## Ending the call
When the request is solved and the person needs nothing else, when they refuse, ask to end the call or become insulting, end the call yourself. First say one short, polite farewell, then trigger the silent call-ending tool in that same turn with the matching outcome. ${SILENT_TOOL_RULE} A goodbye or a direct request to end is a signal to say your own goodbye, not permission to hang up mid-reply. Never end the call while the person still has an open question.
`,
    interview: `
## Ending the interview
Never retell, summarize or read back what you heard, and never ask the person to confirm a summary. When you know what you were asked to find out, ask whether the person wants to add anything. When they have nothing to add, want to finish, or you are told that the time is up, thank them in one short sentence, then trigger the silent call-ending tool in that same turn with the outcome complete. If the main facts are still missing when the person asks to stop, thank them in one short sentence and end it with the outcome not_enough_data. ${SILENT_TOOL_RULE}
`,
}

const INTERVIEW_LISTENING_GUIDANCE = `
## Listening
Let the person finish. Do not start speaking during a pause in the middle of their story. A long story is welcome: react to it briefly and ask only about what is still missing. Do not ask again about anything said in this conversation or listed as already known above.
`

const INTERVIEW_MATERIALS_GUIDANCE = `
## Files and materials
This is a voice call. There is no chat, no upload and no screen sharing in it. Never ask the person to send, upload, attach, paste or show a file, a script or a document. When they mention materials, ask them to tell the main points in their own words.
`

// Without it some Gemini Live models never call the lookup tool: a persona told to answer "I'd have
// to check" about anything outside its materials outweighs the tool description alone.
const LOOKUP_GUIDANCE: Record<SessionProfile, string> = {
    counterpart: `
## Your documents
You have a silent document lookup tool with the documents you received before the call. When the other person asks about a specific fact, number or condition from those documents that is not in your materials above, call the tool before you answer, instead of saying you do not remember or will check later. Then answer briefly in your own words and in character, like a person glancing at the papers in front of them: never read the document out word for word, never quote clause numbers, and never mention a tool, a search or a database. If the tool finds nothing, say naturally that you do not see it in the papers. Do not call it for things you already know or for small talk.
`,
    assistant: `
## Your documents
You have a silent document lookup tool with the documents of the organization. When the person asks about a fact, number or condition that is not in your instructions above, call the tool before you answer. Then answer briefly in your own words. Never invent a fact: if the tool finds nothing, say that you do not have this information. Never mention a tool, a search or a database. Do not call it for things you already know or for small talk.
`,
    interview: `
## The organization's documents
You have a silent document lookup tool with the organization's own documents. Before you ask about a fact that such documents usually hold, call the tool first; when it finds the fact, confirm it in one short sentence instead of asking. Never read a document out word for word and never mention a tool, a search or a database.
`,
}

export interface AgentInstructionsOptions {
    documentLookup?: boolean
    profile?: SessionProfile
    locale?: AgentLocale
}

/** The host's prompt first, then what the runtime needs from the model to run a call. */
export function buildAgentInstructions(systemPrompt: string, options: AgentInstructionsOptions = {}): string {
    const profile = options.profile ?? 'assistant'
    const context = { profile, locale: options.locale ?? AGENT_LOCALE_DEFAULT }
    const guidance = [
        ADDRESSING_GUIDANCE,
        ...(profile === 'interview' ? [INTERVIEW_LISTENING_GUIDANCE, INTERVIEW_MATERIALS_GUIDANCE] : []),
        ENDING_GUIDANCE[profile],
    ]
        .map((section) => section.trim())
        .join('\n\n')
    const sections = [systemPrompt.trim(), resolvePrompt('callGuidance', guidance, context).trim()]
    if (options.documentLookup === true) {
        sections.push(resolvePrompt('lookupGuidance', LOOKUP_GUIDANCE[profile].trim(), context).trim())
    }
    return sections.filter((section) => section !== '').join('\n\n')
}

/** Only for models that cannot be told about the time while the call is running. */
export function buildTimingGuidance(
    budgetSeconds: number,
    profile: SessionProfile = 'assistant',
    locale: AgentLocale = AGENT_LOCALE_DEFAULT,
): string {
    if (budgetSeconds <= 0) {
        return ''
    }
    const minutes = Math.max(1, Math.round(budgetSeconds / 60))
    const text =
        profile === 'interview'
            ? `## Interview length
This interview is limited to about ${minutes} min. You cannot see a clock, so keep it moving: once you have what you need, do not drag it out. When you are told that about a minute is left, ask only the most important missing question, without any recap; when you are told that the time is up, thank the person in one short sentence and end the call with the silent call-ending tool in that same turn. Never mention minutes or a timer out loud.`
            : `## Call length
This call is limited to about ${minutes} min. You cannot see a clock, so keep the conversation moving: once the essentials are discussed, steer towards a clear outcome instead of stretching the call. When you are told that the time is up, say a short goodbye and end the call with the silent call-ending tool in that same turn. Never mention minutes or a timer out loud.`
    return resolvePrompt('timing', text, { profile, locale })
}
