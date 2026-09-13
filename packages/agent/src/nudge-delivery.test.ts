import { describe, expect, test } from 'bun:test'
import type { voice } from '@livekit/agents'
import { createNudgeDeliverer } from './nudge.js'
import { supportsContextOnlyInstructions } from './realtime-model.js'

function fakeAgent(): { agent: voice.Agent; updates: number[] } {
    const updates: number[] = []
    const agent = {
        get chatCtx(): { copy: () => void } {
            throw new Error('chat context must not be read')
        },
        updateChatCtx: async (): Promise<void> => {
            updates.push(1)
        },
    } as unknown as voice.Agent
    return { agent, updates }
}

describe('context-only instruction delivery', () => {
    test('Gemini cannot take a silent instruction without blocking its audio input', () => {
        expect(supportsContextOnlyInstructions('gemini')).toBe(false)
        expect(supportsContextOnlyInstructions('openai')).toBe(true)
    })

    test('a deliverer for a spoken-only provider never touches the chat context', async () => {
        const { agent, updates } = fakeAgent()
        const deliver = createNudgeDeliverer(agent, 'base', 'uk', false)

        await deliver('перша інструкція')
        await deliver('друга інструкція')

        expect(updates).toEqual([])
    })
})
