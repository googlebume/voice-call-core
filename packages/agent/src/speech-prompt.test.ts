import { describe, expect, test } from 'bun:test'
import type { voice } from '@livekit/agents'
import type { RealtimeModelHandle } from './realtime-model.js'
import { createPromptSpeechController, ServerInitiatedSpeech, stageDirection } from './speech-prompt.js'

describe('stageDirection', () => {
    test('marks the instruction as coming from the call system, not from the manager', () => {
        const text = stageDirection('  Почни дзвінок коротким привітанням.  ')

        expect(text).toContain('not words of the manager')
        expect(text).toContain('Почни дзвінок коротким привітанням.)')
    })
})

describe('ServerInitiatedSpeech', () => {
    test('finishes once the client has spoken and gone quiet again', async () => {
        const speech = new ServerInitiatedSpeech(10_000)

        speech.onAgentState('thinking')
        expect(speech.isSettled()).toBe(false)
        speech.onAgentState('speaking')
        expect(speech.isSettled()).toBe(false)
        speech.onAgentState('listening')

        await speech.waitForPlayout()
        expect(speech.isSettled()).toBe(true)
    })

    test('does not finish on a quiet state before the client started speaking', () => {
        const speech = new ServerInitiatedSpeech(10_000)

        speech.onAgentState('listening')

        expect(speech.isSettled()).toBe(false)
        speech.interrupt()
    })

    test('never waits forever when the model stays silent', async () => {
        const speech = new ServerInitiatedSpeech(5)

        await speech.waitForPlayout()

        expect(speech.isSettled()).toBe(true)
    })

    test('an interruption releases whoever waits for the playout', async () => {
        const speech = new ServerInitiatedSpeech(10_000)

        speech.interrupt()
        await speech.waitForPlayout()

        expect(speech.isSettled()).toBe(true)
    })
})

describe('createPromptSpeechController direct', () => {
    const session = {} as voice.AgentSession

    test('GPT-Live gets the instruction as a stage direction it acts on itself', () => {
        const sent: string[] = []
        const realtime = {
            sendCommentary: (text: string): boolean => {
                sent.push(text)
                return true
            },
        } as unknown as RealtimeModelHandle
        const controller = createPromptSpeechController(session, realtime, 's1')

        const speech = controller.direct?.('Answer the phone.')

        expect(sent).toEqual([stageDirection('Answer the phone.')])
        speech?.interrupt()
    })

    test('a stage direction before the live session exists settles at once', async () => {
        const realtime = { sendCommentary: (): boolean => false } as unknown as RealtimeModelHandle
        const controller = createPromptSpeechController(session, realtime, 's1')

        await controller.direct?.('Answer the phone.').waitForPlayout()
    })

    test('other models have no stage directions', () => {
        const realtime = { sendCommentary: null } as unknown as RealtimeModelHandle
        expect(createPromptSpeechController(session, realtime, 's1').direct).toBeNull()
    })
})

