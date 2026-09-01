import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'

export interface FarewellDictionary {
    farewell: readonly string[]
    agreement: readonly string[]
    closing: readonly string[]
}

export const FAREWELL_DICTIONARIES: Record<AgentLocale, FarewellDictionary> = {
    uk: {
        farewell: [
            'до побачення',
            'на все добре',
            'гарного дня',
            'бувайте',
            'дякую я подумаю',
        ],
        agreement: ['домовились', 'надішліть', 'чекаю'],
        closing: ['дякую', 'гарного', 'бувайте', 'до побачення', 'на все добре'],
    },
    en: {
        farewell: [
            'goodbye',
            'have a good day',
            'talk to you later',
            'i will think about it',
            'bye',
            'see you',
        ],
        agreement: ['agreed', 'send it over', 'sounds good', 'send the details'],
        closing: ['thank you', 'thanks', 'have a nice day', 'bye', 'goodbye'],
    },
    fr: {
        farewell: [
            'au revoir',
            'bonne journée',
            'je vais y réfléchir',
            'à bientôt',
            'merci je vais réfléchir',
        ],
        agreement: ['daccord', 'envoyez', 'entendu', 'jattends'],
        closing: ['merci', 'bonne journée', 'au revoir', 'à bientôt'],
    },
    de: {
        farewell: [
            'auf wiederhören',
            'schönen tag noch',
            'ich denke darüber nach',
            'tschüss',
            'auf wiedersehen',
        ],
        agreement: ['abgemacht', 'senden sie', 'einverstanden', 'ich warte'],
        closing: ['danke', 'vielen dank', 'schönen tag', 'tschüss', 'auf wiederhören'],
    },
    it: {
        farewell: [
            'arrivederci',
            'buona giornata',
            'ci penso',
            'a presto',
            'grazie ci penso',
        ],
        agreement: ['daccordo', 'invii', 'aspetto', 'va bene'],
        closing: ['grazie', 'buona giornata', 'arrivederci', 'a presto'],
    },
    es: {
        farewell: [
            'hasta luego',
            'buen día',
            'lo voy a pensar',
            'adiós',
            'muchas gracias lo pensaré',
        ],
        agreement: ['de acuerdo', 'envíeme', 'trato hecho', 'espero'],
        closing: ['gracias', 'muchas gracias', 'buen día', 'hasta luego', 'adiós'],
    },
}

function normalize(text: string): string {
    return text
        .toLowerCase()
        .replace(/['’]/g, '')
        .replace(/[^\p{L}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
}

function hasWholePhrase(text: string, phrase: string): boolean {
    const escaped = phrase.replace(/\s+/g, '\\s+')
    const pattern = new RegExp(`(?:^|\\s)${escaped}(?:\\s|$)`, 'u')
    return pattern.test(text)
}

function hasAnyPhrase(text: string, phrases: readonly string[]): boolean {
    for (const phrase of phrases) {
        if (hasWholePhrase(text, phrase)) {
            return true
        }
    }
    return false
}

export function looksLikeFarewell(text: string, locale: AgentLocale = AGENT_LOCALE_DEFAULT): boolean {
    const normalized = normalize(text)
    if (normalized === '') {
        return false
    }
    const dict = FAREWELL_DICTIONARIES[locale] ?? FAREWELL_DICTIONARIES[AGENT_LOCALE_DEFAULT]
    if (hasAnyPhrase(normalized, dict.farewell)) {
        return true
    }
    const hasAgreement = hasAnyPhrase(normalized, dict.agreement)
    const hasClosing = hasAnyPhrase(normalized, dict.closing)
    return hasAgreement && hasClosing
}
