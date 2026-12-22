import { resolvePrompt } from './prompts.js'
import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'

export const INTERVIEW_SILENCE_HINT_MS = 30_000

export const INTERVIEW_SILENCE_HINT_TEXTS: Record<AgentLocale, string> = {
    uk: 'Можете пропустити це питання, повернемося до нього пізніше.',
    en: 'You can skip this question, we will come back to it later.',
    de: 'Sie können diese Frage überspringen, wir kommen später darauf zurück.',
    es: 'Puede saltarse esta pregunta, volveremos a ella más tarde.',
    fr: 'Vous pouvez passer cette question, nous y reviendrons plus tard.',
    it: 'Può saltare questa domanda, ci torneremo più tardi.',
}

export function interviewSilenceHintInstruction(locale: AgentLocale): string {
    const text = INTERVIEW_SILENCE_HINT_TEXTS[locale] ?? INTERVIEW_SILENCE_HINT_TEXTS[AGENT_LOCALE_DEFAULT]
    const instruction =
        'The person has been silent for a while. Say exactly this one sentence in a calm, friendly ' +
        `tone and nothing else, then wait for them: "${text}" Do not ask another question, do not end the ` +
        'call and do not call any tool.'
    return resolvePrompt('silenceHint', instruction, { profile: 'interview', locale })
}

export interface InterviewSilenceHintOptions {
    silenceMs: number
    now: () => number
}

export class InterviewSilenceHint {
    private readonly options: InterviewSilenceHintOptions
    private lastSpeechAtMs: number
    private hinted = false

    constructor(options: InterviewSilenceHintOptions) {
        this.options = options
        this.lastSpeechAtMs = options.now()
    }

    onSpeech(): void {
        this.lastSpeechAtMs = this.options.now()
        this.hinted = false
    }

    check(blocked: boolean): boolean {
        if (this.hinted) {
            return false
        }
        if (blocked) {
            this.lastSpeechAtMs = this.options.now()
            return false
        }
        if (this.options.now() - this.lastSpeechAtMs < this.options.silenceMs) {
            return false
        }
        this.hinted = true
        return true
    }
}
