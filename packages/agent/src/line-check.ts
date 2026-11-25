import {
    LINE_CHECK_END_DELAY_MS,
    LINE_CHECK_SENTENCE,
    LINE_CHECK_SPEECH_MAX_MS,
} from './phone.js'
import type { PromptedSpeech } from './speech-prompt.js'

export interface LineCheckDeps {
    postStarted: () => Promise<void>
    say: (sentence: string) => PromptedSpeech
    postEnded: () => Promise<void>
    sleep: (ms: number) => Promise<void>
    speechMaxMs?: number
}

export async function runLineCheck(deps: LineCheckDeps): Promise<void> {
    await deps.postStarted()
    const speech = deps.say(LINE_CHECK_SENTENCE)
    await Promise.race([
        speech.waitForPlayout().catch(() => undefined),
        deps.sleep(deps.speechMaxMs ?? LINE_CHECK_SPEECH_MAX_MS),
    ])
    await deps.sleep(LINE_CHECK_END_DELAY_MS)
    await deps.postEnded()
}
