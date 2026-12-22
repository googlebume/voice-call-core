import { describe, expect, test } from 'bun:test'
import { buildAgentInstructions, buildTimingGuidance } from './agent-instructions.js'

describe('buildAgentInstructions', () => {
    test('keeps the assembled prompt and appends the name-addressing rule', () => {
        const instructions = buildAgentInstructions('Scenario context: user name is Іван.')

        expect(instructions).toStartWith('Scenario context: user name is Іван.')
        expect(instructions).toContain('use that actual name')
        expect(instructions).toContain('Never use a role label')
        expect(instructions).toContain('become insulting')
        expect(instructions).toContain('call-ending tool')
        expect(instructions).toContain('must itself clearly be a goodbye')
    })

    test('інструкція вимагає звертатись лише іменем', () => {
        const instructions = buildAgentInstructions('Scenario context.')

        expect(instructions).toContain('Address the person by their given name alone')
    })

    test('інструкція називає кличний відмінок і дає приклади', () => {
        const instructions = buildAgentInstructions('Scenario context.')

        expect(instructions).toContain('vocative case')
        expect(instructions).toContain('Сергію')
        expect(instructions).toContain('Олено')
    })

    test('інструкція забороняє вигадувати форму', () => {
        const instructions = buildAgentInstructions('Scenario context.')

        expect(instructions).toContain('do not guess a distorted form')
        expect(instructions).toContain('without a direct address')
    })

    test('інструкція забороняє рольову етикетку поруч з іменем', () => {
        const instructions = buildAgentInstructions('Scenario context.')

        expect(instructions).toContain('Never use a role label')
        expect(instructions).toContain('Never pronounce a patronymic or surname')
    })

    test('наявні правила завершення дзвінка не зникли', () => {
        const instructions = buildAgentInstructions('Scenario context.')

        expect(instructions).toContain('call-ending tool')
        expect(instructions).toContain('must itself clearly be a goodbye')
        expect(instructions).toContain('become insulting')
    })
})

describe('document lookup guidance', () => {
    test('is absent when the session has no document lookup', () => {
        const instructions = buildAgentInstructions('Scenario context.')

        expect(instructions).not.toContain('## Your documents')
    })

    test('tells the model to use the tool instead of claiming it does not remember', () => {
        const instructions = buildAgentInstructions('Scenario context.', { documentLookup: true, profile: 'counterpart' })

        expect(instructions).toContain('## Your documents')
        expect(instructions).toContain('call the tool before you answer')
        expect(instructions).toContain('instead of saying you do not remember')
    })

    test('keeps the answer in character and the tool silent', () => {
        const instructions = buildAgentInstructions('Scenario context.', { documentLookup: true, profile: 'counterpart' })

        expect(instructions).toContain('never read the document out word for word')
        expect(instructions).toContain('never mention a tool, a search or a database')
    })

    test('comes after the addressing and call-ending rules', () => {
        const instructions = buildAgentInstructions('Scenario context.', { documentLookup: true })

        expect(instructions.indexOf('## Your documents')).toBeGreaterThan(
            instructions.indexOf('## Ending the call'),
        )
    })
})

describe('buildTimingGuidance', () => {
    test('tells the model how long the call may run and how to finish it', () => {
        const guidance = buildTimingGuidance(720)

        expect(guidance).toContain('about 12 min')
        expect(guidance).toContain('call-ending tool')
        expect(guidance).toContain('Never mention minutes or a timer out loud')
    })

    test('never rounds a short call down to zero minutes', () => {
        expect(buildTimingGuidance(20)).toContain('about 1 min')
    })

    test('adds nothing without a known limit', () => {
        expect(buildTimingGuidance(0)).toBe('')
    })
})

describe('interview (profile interview)', () => {
    test('the interviewer gets her own ending rule: complete or not_enough_data, no success or refusal', () => {
        const instructions = buildAgentInstructions('Interview prompt.', { profile: 'interview' })

        expect(instructions).toStartWith('Interview prompt.')
        expect(instructions).toContain('complete')
        expect(instructions).toContain('not_enough_data')
        expect(instructions).not.toContain('definite refusal')
    })

    test('G01: listening, materials and ending sections follow the addressing, in this order', () => {
        const instructions = buildAgentInstructions('Interview prompt.', { profile: 'interview', documentLookup: true })
        const order = [
            '## How to address the other person',
            '## Listening',
            '## Files and materials',
            '## Ending the interview',
            "## The organization's documents",
        ].map((heading) => instructions.indexOf(heading))

        expect(order.every((index) => index > 0)).toBe(true)
        expect([...order].sort((a, b) => a - b)).toEqual(order)
    })

    test('G03: the interviewer never asks for a file and lets the person finish', () => {
        const instructions = buildAgentInstructions('Interview prompt.', { profile: 'interview' })

        expect(instructions).toContain('Never ask the person to send, upload, attach')
        expect(instructions).toContain('Do not start speaking during a pause in the middle of their story.')
    })

    test('G04: every profile ends the call its own way', () => {
        const endings = (['assistant', 'counterpart', 'interview'] as const).map((profile) =>
            buildAgentInstructions('PROMPT', { profile }),
        )
        expect(new Set(endings).size).toBe(3)
        for (const text of endings) {
            expect(text).toContain('call-ending tool')
        }
    })

    test('G05: the interview length rule waits for the main facts', () => {
        expect(buildTimingGuidance(600, 'interview')).toContain('once you have what you need')
    })

    test('the person is addressed by name, like in any other call', () => {
        const instructions = buildAgentInstructions('Interview prompt.', { profile: 'interview' })

        expect(instructions).toContain('## How to address the other person')
        expect(instructions).toContain('vocative case')
    })

    test('the interview ends with a one-sentence thanks and no recap', () => {
        const instructions = buildAgentInstructions('Interview prompt.', { profile: 'interview' })
        const timing = buildTimingGuidance(600, 'interview')

        expect(instructions).toContain('thank them in one short sentence')
        expect(instructions).toContain('Never retell, summarize or read back')
        expect(instructions).not.toContain('summarized what you heard')
        expect(timing).not.toContain('summarize what you heard')
        expect(timing).toContain('without any recap')
    })

    test('the interview looks into the organization documents instead of the agent papers', () => {
        const instructions = buildAgentInstructions('Interview prompt.', { profile: 'interview', documentLookup: true })

        expect(instructions).toContain("## The organization's documents")
        expect(instructions).not.toContain('## Your documents')
    })

    test('the timing rule speaks of an interview, not a practice call', () => {
        const guidance = buildTimingGuidance(600, 'interview')

        expect(guidance).toContain('This interview is limited to about 10 min')
        expect(guidance).not.toContain('practice call')
    })
})
