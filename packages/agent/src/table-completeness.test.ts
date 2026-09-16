import { describe, expect, test } from 'bun:test'
import { AGENT_LOCALES } from './locale.js'
import { NUDGE_TEXTS, type NudgeTrigger } from './nudge.js'
import { WRAP_UP_INSTRUCTIONS } from './closing.js'
import { CARRY_ON_INSTRUCTIONS } from './early-hangup.js'
import { UNFINISHED_CLOSING_INSTRUCTIONS, HANGUP_DEFERRED_REPLY } from './end-call-tool.js'
import { KB_MESSAGES } from './kb-tool.js'
import { TONE_FRAMES, COMMON_RULES, type ResumeTone } from './resume-reaction.js'
import { FAREWELL_DICTIONARIES } from './farewell.js'
import { MANAGER_SILENCE_TEXTS } from './manager-silence.js'

describe('Table completeness across all 6 locales', () => {
    test('NUDGE_TEXTS has complete, non-empty arrays with equal lengths across all locales', () => {
        expect(Object.keys(NUDGE_TEXTS).sort()).toEqual([...AGENT_LOCALES].sort())
        const triggers: NudgeTrigger[] = ['repetition', 'question_variety', 'pressure', 'decision', 'wrapup']

        for (const trigger of triggers) {
            const baseLength = NUDGE_TEXTS.uk[trigger].length
            expect(baseLength).toBeGreaterThan(0)

            for (const locale of AGENT_LOCALES) {
                const variants = NUDGE_TEXTS[locale][trigger]
                expect(variants.length).toBe(baseLength)
                for (const text of variants) {
                    expect(typeof text).toBe('string')
                    expect(text.trim().length).toBeGreaterThan(0)
                }
            }
        }
    })

    test('WRAP_UP_INSTRUCTIONS has complete, non-empty arrays with equal lengths', () => {
        expect(Object.keys(WRAP_UP_INSTRUCTIONS).sort()).toEqual([...AGENT_LOCALES].sort())
        const baseLength = WRAP_UP_INSTRUCTIONS.uk.length
        expect(baseLength).toBeGreaterThan(0)

        for (const locale of AGENT_LOCALES) {
            const list = WRAP_UP_INSTRUCTIONS[locale]
            expect(list.length).toBe(baseLength)
            for (const text of list) {
                expect(typeof text).toBe('string')
                expect(text.trim().length).toBeGreaterThan(0)
            }
        }
    })

    test('CARRY_ON_INSTRUCTIONS has complete, non-empty arrays with equal lengths', () => {
        expect(Object.keys(CARRY_ON_INSTRUCTIONS).sort()).toEqual([...AGENT_LOCALES].sort())
        const baseLength = CARRY_ON_INSTRUCTIONS.uk.length
        expect(baseLength).toBeGreaterThan(0)

        for (const locale of AGENT_LOCALES) {
            const list = CARRY_ON_INSTRUCTIONS[locale]
            expect(list.length).toBe(baseLength)
            for (const text of list) {
                expect(typeof text).toBe('string')
                expect(text.trim().length).toBeGreaterThan(0)
            }
        }
    })

    test('end-call-tool prompt tables have complete non-empty strings', () => {
        expect(Object.keys(UNFINISHED_CLOSING_INSTRUCTIONS).sort()).toEqual([...AGENT_LOCALES].sort())
        expect(Object.keys(HANGUP_DEFERRED_REPLY).sort()).toEqual([...AGENT_LOCALES].sort())

        for (const locale of AGENT_LOCALES) {
            expect(UNFINISHED_CLOSING_INSTRUCTIONS[locale].trim().length).toBeGreaterThan(0)
            expect(HANGUP_DEFERRED_REPLY[locale].trim().length).toBeGreaterThan(0)
        }
    })

    test('KB_MESSAGES has complete non-empty messages for all keys', () => {
        expect(Object.keys(KB_MESSAGES).sort()).toEqual([...AGENT_LOCALES].sort())

        for (const locale of AGENT_LOCALES) {
            const msgs = KB_MESSAGES[locale]
            expect(msgs.empty.trim().length).toBeGreaterThan(0)
            expect(msgs.unavailable.trim().length).toBeGreaterThan(0)
            expect(msgs.limitReached.trim().length).toBeGreaterThan(0)
        }
    })

    test('resume-reaction tables (TONE_FRAMES and COMMON_RULES) are complete and equal in length', () => {
        expect(Object.keys(TONE_FRAMES).sort()).toEqual([...AGENT_LOCALES].sort())
        expect(Object.keys(COMMON_RULES).sort()).toEqual([...AGENT_LOCALES].sort())

        const tones: ResumeTone[] = ['mild', 'annoyed', 'pressed']
        for (const tone of tones) {
            const baseLength = TONE_FRAMES.uk[tone].length
            expect(baseLength).toBeGreaterThan(0)
            for (const locale of AGENT_LOCALES) {
                const list = TONE_FRAMES[locale][tone]
                expect(list.length).toBe(baseLength)
                for (const text of list) {
                    expect(typeof text).toBe('string')
                    expect(text.trim().length).toBeGreaterThan(0)
                }
            }
        }

        const commonRulesBaseLength = COMMON_RULES.uk.length
        expect(commonRulesBaseLength).toBeGreaterThan(0)
        for (const locale of AGENT_LOCALES) {
            const rules = COMMON_RULES[locale]
            expect(rules.length).toBe(commonRulesBaseLength)
            for (const text of rules) {
                expect(typeof text).toBe('string')
                expect(text.trim().length).toBeGreaterThan(0)
            }
        }
    })

    test('MANAGER_SILENCE_TEXTS has complete, non-empty prompts with equal lengths and an end text', () => {
        expect(Object.keys(MANAGER_SILENCE_TEXTS).sort()).toEqual([...AGENT_LOCALES].sort())
        const baseLength = MANAGER_SILENCE_TEXTS.uk.prompts.length
        expect(baseLength).toBeGreaterThan(0)

        for (const locale of AGENT_LOCALES) {
            const texts = MANAGER_SILENCE_TEXTS[locale]
            expect(texts.prompts.length).toBe(baseLength)
            for (const text of texts.prompts) {
                expect(typeof text).toBe('string')
                expect(text.trim().length).toBeGreaterThan(0)
            }
            expect(texts.end.trim().length).toBeGreaterThan(0)
        }
    })

    test('FAREWELL_DICTIONARIES has complete non-empty phrase lists', () => {
        expect(Object.keys(FAREWELL_DICTIONARIES).sort()).toEqual([...AGENT_LOCALES].sort())

        for (const locale of AGENT_LOCALES) {
            const dict = FAREWELL_DICTIONARIES[locale]
            expect(dict.farewell.length).toBeGreaterThanOrEqual(4)
            expect(dict.agreement.length).toBeGreaterThanOrEqual(3)
            expect(dict.closing.length).toBeGreaterThanOrEqual(4)

            for (const phrase of [...dict.farewell, ...dict.agreement, ...dict.closing]) {
                expect(typeof phrase).toBe('string')
                expect(phrase.trim().length).toBeGreaterThan(0)
            }
        }
    })
})

