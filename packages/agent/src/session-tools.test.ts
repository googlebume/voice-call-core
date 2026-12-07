import { voice } from '@livekit/agents'
import { describe, expect, test } from 'bun:test'
import type { WorkerConfig } from './config.js'
import type { EndCallOutcome } from './end-marker.js'
import { outcomeForMode } from './end-marker.js'
import type { SessionMode } from './session-config.js'
import { createSessionTools } from './session-tools.js'

const workerConfig = {
    voiceOrchUrl: 'http://voice-orch.test',
    internalToken: 'x'.repeat(32),
} as WorkerConfig

function toolsFor(mode: SessionMode, kbLookupEnabled: boolean, ended: EndCallOutcome[] = []): ReturnType<typeof createSessionTools> {
    return createSessionTools({
        config: workerConfig,
        sessionConfig: { sessionId: 's1', locale: 'uk', mode, kbLookupEnabled, kbLookupMaxCalls: 3 },
        onEndCall: (outcome) => {
            ended.push(outcome)
            return 'committed'
        },
        finishInterruptedFarewell: true,
        isPaused: () => false,
    })
}

function toolCallContext(): Parameters<ReturnType<typeof createSessionTools>[string]['execute']>[1] {
    const fake: unknown = {
        ctx: {
            waitForPlayout: async (): Promise<void> => undefined,
            speechHandle: { interrupted: false },
            session: {},
        },
    }
    return fake as Parameters<ReturnType<typeof createSessionTools>[string]['execute']>[1]
}

describe('createSessionTools', () => {
    test('an interview with knowledge bases gets end_call and lookup_docs', () => {
        expect(Object.keys(toolsFor('authoring', true)).sort()).toEqual(['end_call', 'lookup_docs'])
    })

    test('an interview without knowledge bases gets end_call only', () => {
        expect(Object.keys(toolsFor('authoring', false))).toEqual(['end_call'])
    })

    test('every course voice session lets the client end the call', () => {
        for (const mode of ['free', 'training', 'exam'] as const) {
            expect(Object.keys(toolsFor(mode, false))).toContain('end_call')
        }
    })

    test('a training client that ends with a deal ends the session with that outcome', async () => {
        const ended: EndCallOutcome[] = []
        const tools = toolsFor('training', false, ended)
        const endCall = tools['end_call']
        if (endCall === undefined) {
            throw new Error('end_call is missing')
        }

        await expect(endCall.execute({ outcome: 'deal' }, toolCallContext())).rejects.toBeInstanceOf(voice.StopResponse)
        expect(ended).toEqual(['deal'])
        expect(outcomeForMode('deal', 'training')).toBe('deal')
    })

    test('an interview ends with brief_ready', async () => {
        const ended: EndCallOutcome[] = []
        const endCall = toolsFor('authoring', false, ended)['end_call']
        if (endCall === undefined) {
            throw new Error('end_call is missing')
        }

        await expect(endCall.execute({ outcome: 'brief_ready' }, toolCallContext())).rejects.toBeInstanceOf(voice.StopResponse)
        expect(ended).toEqual(['brief_ready'])
        expect(outcomeForMode('brief_ready', 'authoring')).toBe('brief_ready')
    })
})
