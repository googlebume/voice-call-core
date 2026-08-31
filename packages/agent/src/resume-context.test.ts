import { describe, expect, it } from 'bun:test'
import { buildResumeChatContext } from './resume-context.js'

describe('buildResumeChatContext', () => {
    it('flips the transcript roles: the agent is the assistant, the manager is the user', () => {
        const context = buildResumeChatContext([
            { speaker: 'client', text: 'Слухаю вас' },
            { speaker: 'manager', text: 'Добрий день' },
        ])

        expect(context).not.toBeNull()
        const roles = context?.items.map((item) => ('role' in item ? item.role : null))
        expect(roles).toEqual(['assistant', 'user'])
    })

    it('keeps the conversation in the order it happened', () => {
        const context = buildResumeChatContext([
            { speaker: 'manager', text: 'Перше' },
            { speaker: 'client', text: 'Друге' },
            { speaker: 'manager', text: 'Третє' },
        ])

        const texts = context?.items.map((item) => ('textContent' in item ? item.textContent : ''))
        expect(texts).toEqual(['Перше', 'Друге', 'Третє'])
    })

    it('returns null when there is nothing to remember', () => {
        expect(buildResumeChatContext([])).toBeNull()
        expect(buildResumeChatContext([{ speaker: 'manager', text: '   ' }])).toBeNull()
    })
})
