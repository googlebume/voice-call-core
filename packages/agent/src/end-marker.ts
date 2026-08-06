export type EndCallOutcome = 'deal' | 'refusal' | 'timeout' | ''

export interface EndMarkerResult {
    text: string
    shouldEnd: boolean
    outcome: EndCallOutcome
}

const END_CALL_PATTERN = /\[END_CALL(?:\s*:\s*(\w+)\s*)?\]/gi

function parseOutcome(raw: string | undefined): EndCallOutcome {
    if (raw === undefined) {
        return ''
    }
    const normalized = raw.trim().toLowerCase()
    if (normalized === 'deal' || normalized === 'refusal' || normalized === 'timeout') {
        return normalized
    }
    return ''
}

export function stripEndCallMarker(text: string): EndMarkerResult {
    let shouldEnd = false
    let outcome: EndCallOutcome = ''

    const cleaned = text
        .replace(END_CALL_PATTERN, (_match, suffix?: string) => {
            shouldEnd = true
            const parsed = parseOutcome(suffix)
            if (parsed !== '') {
                outcome = parsed
            }
            return ''
        })
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()

    return { text: cleaned, shouldEnd, outcome }
}
