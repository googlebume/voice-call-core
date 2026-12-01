import type { SessionMode } from './session-config.js'

export type TrainingEndCallOutcome = 'deal' | 'refusal' | 'timeout'
/** Outcomes of an authoring interview: the admin said enough for a course brief, or not. */
export type AuthoringEndCallOutcome = 'brief_ready' | 'not_enough_data'
export type EndCallOutcome = TrainingEndCallOutcome | AuthoringEndCallOutcome | ''

export interface EndMarkerResult {
    text: string
    shouldEnd: boolean
    outcome: EndCallOutcome
}

const END_CALL_PATTERN = /\[END_CALL(?:\s*:\s*(\w+)\s*)?\]/gi

const SPOKEN_TOOL_PATTERN = /\bend_call\b\s*(?:[({]\s*(?:["']?outcome["']?\s*[:=]\s*)?["']?([a-z]*)["']?[^)}\n]*[)}]?)?/gi

const SPOKEN_LABEL_PATTERN = /\bEND CALL\b/g

export const TRAINING_END_CALL_OUTCOMES: readonly TrainingEndCallOutcome[] = ['deal', 'refusal', 'timeout']
export const AUTHORING_END_CALL_OUTCOMES: readonly AuthoringEndCallOutcome[] = ['brief_ready', 'not_enough_data']

const OUTCOMES: readonly Exclude<EndCallOutcome, ''>[] = [...TRAINING_END_CALL_OUTCOMES, ...AUTHORING_END_CALL_OUTCOMES]

/** The outcomes the agent of this session mode may end a call with. */
export function endCallOutcomesFor(mode: SessionMode): readonly Exclude<EndCallOutcome, ''>[] {
    return mode === 'authoring' ? AUTHORING_END_CALL_OUTCOMES : TRAINING_END_CALL_OUTCOMES
}

/**
 * Drops an outcome the session mode does not know: the orchestrator rejects a training call that
 * ends with brief_ready, and an interview that ends with a deal, so such a marker ends the call
 * without an outcome instead.
 */
export function outcomeForMode(outcome: EndCallOutcome, mode: SessionMode): EndCallOutcome {
    return outcome !== '' && endCallOutcomesFor(mode).includes(outcome) ? outcome : ''
}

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
