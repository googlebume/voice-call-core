const FAREWELL_PHRASES = [
    'до побачення',
    'на все добре',
    'гарного дня',
    'бувайте',
    'дякую я подумаю',
] as const

const AGREEMENT_WORDS = ['домовились', 'надішліть', 'чекаю'] as const

const CLOSING_SIGNALS = ['дякую', 'гарного', 'бувайте', 'до побачення', 'на все добре'] as const

/**
 * Phrases a manager uses when they want the exercise to stop. The hangup floor must not fight
 * that: deferring the client's goodbye after "давай закінчимо" is what made the model invent a
 * new conversation instead of hanging up.
 */
const MANAGER_ENDING_PHRASES = [
    'давай закінчимо',
    'давайте закінчимо',
    'давай завершимо',
    'давайте завершимо',
    'закінчуємо',
    'завершуємо',
    'завершуй',
    'закінчуй',
    'клади трубку',
    'поклади трубку',
    'можемо закінчити',
    'можна закінчити',
    'все дякую',
    'все до побачення',
    'на цьому все',
    'let s wrap up',
    'lets wrap up',
    'wrap it up',
    'end the call',
    'hang up',
    'goodbye',
    'bye bye',
] as const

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

/** True when the manager is asking to stop the call, not merely saying thanks mid-pitch. */
export function looksLikeManagerEnding(text: string): boolean {
    const normalized = normalize(text)
    if (normalized === '') {
        return false
    }
    if (hasAnyPhrase(normalized, MANAGER_ENDING_PHRASES)) {
        return true
    }
    // A bare farewell from the manager is the same request: they are leaving the exercise.
    return hasAnyPhrase(normalized, FAREWELL_PHRASES)
}
