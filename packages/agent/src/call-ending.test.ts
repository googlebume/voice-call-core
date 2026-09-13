import { describe, expect, test } from 'bun:test'
import {
    detectManagerEndSignal,
    fallbackOutcome,
    managerEndInstruction,
    type ManagerEndSignal,
} from './call-ending.js'
import { AGENT_LOCALES } from './locale.js'

describe('detectManagerEndSignal', () => {
    test('образа має пріоритет над прощанням', () => {
        expect(detectManagerEndSignal('ти дурень, до побачення', 'uk')).toBe('abuse')
    })

    test('пряме прохання завершити розпізнається для всіх шести локалей', () => {
        const phrasesByLocale: Record<string, string> = {
            uk: 'давай прощайся',
            en: 'let us end the call',
            fr: 'termine l appel',
            de: 'beende das gespräch',
            it: 'chiudi la chiamata',
            es: 'termina la llamada',
        }
        for (const locale of AGENT_LOCALES) {
            expect(detectManagerEndSignal(phrasesByLocale[locale]!, locale)).toBe('explicit_end')
        }
    })

    test('нейтральна репліка → null', () => {
        expect(detectManagerEndSignal('розкажіть про тарифи, будь ласка', 'uk')).toBeNull()
    })
})

describe('fallbackOutcome', () => {
    test('abuse → refusal, farewell і explicit_end → порожній рядок', () => {
        expect(fallbackOutcome('abuse')).toBe('refusal')
        expect(fallbackOutcome('farewell')).toBe('')
        expect(fallbackOutcome('explicit_end')).toBe('')
    })
})

describe('managerEndInstruction', () => {
    test('повертає непорожній рядок для кожної пари сигнал × локаль', () => {
        const signals: ManagerEndSignal[] = ['farewell', 'explicit_end', 'abuse']
        for (const signal of signals) {
            for (const locale of AGENT_LOCALES) {
                const instruction = managerEndInstruction(signal, locale)
                expect(instruction.length).toBeGreaterThan(0)
            }
        }
    })
})

describe('manager end instructions', () => {
    test('never names the call-ending tool, so the model has nothing to read out loud', () => {
        for (const locale of AGENT_LOCALES) {
            for (const signal of ['farewell', 'explicit_end', 'abuse'] as const) {
                const instruction = managerEndInstruction(signal, locale)
                expect(instruction).not.toContain('end_call')
                expect(instruction).not.toMatch(/\b(deal|timeout)\b/)
            }
        }
    })
})
