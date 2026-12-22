import type { SessionProfile } from './prompts.js'

export interface OutcomeOption {
    id: string
    /** Told to the model: when to end the call with this outcome. */
    description: string
}

/** Empty when the call ended without an outcome. */
export type EndCallOutcome = string

export interface EndMarkerResult {
    text: string
    shouldEnd: boolean
    outcome: EndCallOutcome
}

const END_CALL_PATTERN = /\[END_CALL(?:\s*:\s*(\w+)\s*)?\]/gi

const SPOKEN_TOOL_PATTERN = /\bend_call\b\s*(?:[({]\s*(?:["']?outcome["']?\s*[:=]\s*)?["']?([a-z0-9_]*)["']?[^)}\n]*[)}]?)?/gi

const SPOKEN_LABEL_PATTERN = /\bEND CALL\b/g

export const DIALOG_OUTCOMES: readonly OutcomeOption[] = [
    { id: 'success', description: 'agreement or the request is solved (домовленість, Einigung, acuerdo, accord, accordo)' },
    { id: 'refusal', description: 'refusal or rudeness (відмова, Ablehnung, rechazo, refus, rifiuto)' },
    {
        id: 'timeout',
        description: 'time ran out (час вийшов, Zeit abgelaufen, tiempo agotado, temps écoulé, tempo scaduto)',
    },
]

export const INTERVIEW_OUTCOMES: readonly OutcomeOption[] = [
    { id: 'complete', description: 'enough was said, the main facts are known' },
    { id: 'not_enough_data', description: 'too little was said' },
]

const OUTCOMES: readonly string[] = [...DIALOG_OUTCOMES, ...INTERVIEW_OUTCOMES].map((outcome) => outcome.id)

const OUTCOME_ID = /^[a-z][a-z0-9_]{0,39}$/

export function readOutcomes(value: unknown): readonly OutcomeOption[] {
    if (!Array.isArray(value)) {
        return []
    }
    const outcomes: OutcomeOption[] = []
    for (const item of value) {
        if (typeof item !== 'object' || item === null) {
            continue
        }
        const { id, description } = item as Record<string, unknown>
        if (typeof id === 'string' && OUTCOME_ID.test(id) && !outcomes.some((known) => known.id === id)) {
            outcomes.push({ id, description: typeof description === 'string' ? description : '' })
        }
    }
    return outcomes
}

/** The outcomes the agent of this session may end a call with: the host's own, or the profile's. */
export function endCallOutcomesFor(
    profile: SessionProfile,
    custom: readonly OutcomeOption[] = [],
): readonly OutcomeOption[] {
    if (custom.length > 0) {
        return custom
    }
    return profile === 'interview' ? INTERVIEW_OUTCOMES : DIALOG_OUTCOMES
}

/** Drops an outcome the session does not know: the call then ends without one. */
export function outcomeForProfile(
    outcome: EndCallOutcome,
    profile: SessionProfile,
    custom: readonly OutcomeOption[] = [],
): EndCallOutcome {
    return endCallOutcomesFor(profile, custom).some((known) => known.id === outcome) ? outcome : ''
}

const MIN_OUTCOME_PREFIX = 3

function parseOutcome(raw: string | undefined, known: readonly string[]): EndCallOutcome {
    if (raw === undefined) {
        return ''
    }
    const normalized = raw.trim().toLowerCase()
    const exact = known.find((outcome) => outcome === normalized)
    if (exact !== undefined) {
        return exact
    }
    if (normalized.length < MIN_OUTCOME_PREFIX) {
        return ''
    }
    return known.find((outcome) => outcome.startsWith(normalized)) ?? ''
}

export function stripEndCallMarker(text: string, known: readonly string[] = OUTCOMES): EndMarkerResult {
    let shouldEnd = false
    let outcome: EndCallOutcome = ''

    const takeMarker = (_match: string, suffix?: string): string => {
        shouldEnd = true
        const parsed = parseOutcome(suffix, known)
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
