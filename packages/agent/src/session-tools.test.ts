import { voice } from '@livekit/agents'
import { describe, expect, test } from 'bun:test'
import type { WorkerConfig } from './config.js'
import type { EndCallOutcome } from './end-marker.js'
import { outcomeForProfile } from './end-marker.js'
import type { SessionProfile } from './session-config.js'
import { createSessionTools } from './session-tools.js'

const workerConfig = {
    coreUrl: 'http://voice-orch.test',
    internalToken: 'x'.repeat(32),
} as WorkerConfig

function toolsFor(profile: SessionProfile, kbLookupEnabled: boolean, ended: EndCallOutcome[] = []): ReturnType<typeof createSessionTools> {
    return createSessionTools({
        config: workerConfig,
        sessionConfig: { sessionId: 's1', locale: 'uk', profile, kbLookupEnabled, kbLookupMaxCalls: 3 },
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
        expect(Object.keys(toolsFor('interview', true)).sort()).toEqual(['end_call', 'lookup_docs'])
    })

    test('an interview without knowledge bases gets end_call only', () => {
        expect(Object.keys(toolsFor('interview', false))).toEqual(['end_call'])
    })

    test('every session lets the agent end the call', () => {
        for (const profile of ['counterpart', 'counterpart', 'counterpart'] as const) {
            expect(Object.keys(toolsFor(profile, false))).toContain('end_call')
        }
    })

    test('a counterpart agent that ends with a deal ends the session with that outcome', async () => {
        const ended: EndCallOutcome[] = []
        const tools = toolsFor('counterpart', false, ended)
        const endCall = tools['end_call']
        if (endCall === undefined) {
            throw new Error('end_call is missing')
        }

        await expect(endCall.execute({ outcome: 'success' }, toolCallContext())).rejects.toBeInstanceOf(voice.StopResponse)
        expect(ended).toEqual(['success'])
        expect(outcomeForProfile('success', 'counterpart')).toBe('success')
    })

    test('an interview ends with complete', async () => {
        const ended: EndCallOutcome[] = []
        const endCall = toolsFor('interview', false, ended)['end_call']
        if (endCall === undefined) {
            throw new Error('end_call is missing')
        }

        await expect(endCall.execute({ outcome: 'complete' }, toolCallContext())).rejects.toBeInstanceOf(voice.StopResponse)
        expect(ended).toEqual(['complete'])
        expect(outcomeForProfile('complete', 'interview')).toBe('complete')
    })
})
