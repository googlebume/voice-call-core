export type EndCallOutcome = 'deal' | 'refusal' | 'timeout' | ''

export interface EndMarkerResult {
    text: string
    shouldEnd: boolean
    outcome: EndCallOutcome
}

const END_CALL_PATTERN = /\[END_CALL(?:\s*:\s*(\w+)\s*)?\]/gi

const SPOKEN_TOOL_PATTERN = /\bend_call\b\s*(?:[({]\s*(?:["']?outcome["']?\s*[:=]\s*)?["']?([a-z]*)["']?[^)}\n]*[)}]?)?/gi

const SPOKEN_LABEL_PATTERN = /\bEND CALL\b/g

const OUTCOMES: readonly Exclude<EndCallOutcome, ''>[] = ['deal', 'refusal', 'timeout']

const MIN_OUTCOME_PREFIX = 3

function parseOutcome(raw: string | undefined): EndCallOutcome {
    if (raw === undefined) {
        return ''
    }
    const normalized = raw.trim().toLowerCase()
    const exact = OUTCOMES.find((outcome) => outcome === normalized)
    if (exact !== undefined) {
        return exact
    }
    if (normalized.length < MIN_OUTCOME_PREFIX) {
        return ''
    }
    return OUTCOMES.find((outcome) => outcome.startsWith(normalized)) ?? ''
}

export function stripEndCallMarker(text: string): EndMarkerResult {
    let shouldEnd = false
    let outcome: EndCallOutcome = ''

    const takeMarker = (_match: string, suffix?: string): string => {
        shouldEnd = true
        const parsed = parseOutcome(suffix)
        if (parsed !== '') {
            outcome = parsed
        }
        return ''
    }

    const cleaned = text
        .replace(END_CALL_PATTERN, takeMarker)
        .replace(SPOKEN_TOOL_PATTERN, takeMarker)
        .replace(SPOKEN_LABEL_PATTERN, (match: string) => takeMarker(match))
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()

    return { text: cleaned, shouldEnd, outcome }
}
