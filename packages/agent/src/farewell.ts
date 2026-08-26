const FAREWELL_PHRASES = [
    'до побачення',
    'на все добре',
    'гарного дня',
    'бувайте',
    'дякую я подумаю',
] as const

const AGREEMENT_WORDS = ['домовились', 'надішліть', 'чекаю'] as const

const CLOSING_SIGNALS = ['дякую', 'гарного', 'бувайте', 'до побачення', 'на все добре'] as const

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

export function looksLikeFarewell(text: string): boolean {
    const normalized = normalize(text)
    if (normalized === '') {
        return false
    }
    if (hasAnyPhrase(normalized, FAREWELL_PHRASES)) {
        return true
    }
    const hasAgreement = hasAnyPhrase(normalized, AGREEMENT_WORDS)
    const hasClosing = hasAnyPhrase(normalized, CLOSING_SIGNALS)
    return hasAgreement && hasClosing
}
