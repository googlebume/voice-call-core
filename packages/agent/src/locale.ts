export const AGENT_LOCALES = ['uk', 'en', 'fr', 'de', 'it', 'es'] as const

export type AgentLocale = (typeof AGENT_LOCALES)[number]

export const AGENT_LOCALE_DEFAULT: AgentLocale = 'uk'

export function toAgentLocale(value: unknown): AgentLocale {
    if (typeof value === 'string' && (AGENT_LOCALES as readonly string[]).includes(value)) {
        return value as AgentLocale
    }
    return AGENT_LOCALE_DEFAULT
}

