import type { voice } from '@livekit/agents'
import type { PromptedSpeech } from './speech-prompt.js'

const GENERATING_STATES: ReadonlySet<voice.AgentState> = new Set<voice.AgentState>(['thinking', 'speaking'])

export function mustSilenceWhilePaused(paused: boolean, state: voice.AgentState): boolean {
    return paused && GENERATING_STATES.has(state)
}

export interface InterruptibleSpeech {
    readonly allowInterruptions: boolean
    readonly interrupted: boolean
    interrupt(): unknown
}

export function interruptSpeechCreatedWhilePaused(paused: boolean, speech: InterruptibleSpeech): boolean {
    if (!paused || speech.interrupted || !speech.allowInterruptions) {
        return false
    }
    speech.interrupt()
    return true
}

export function interruptPromptedSpeeches(speeches: readonly (PromptedSpeech | null)[]): number {
    let interrupted = 0
    for (const speech of speeches) {
        if (speech === null) {
            continue
        }
        try {
            speech.interrupt()
            interrupted += 1
        } catch {
            continue
        }
    }
    return interrupted
}
