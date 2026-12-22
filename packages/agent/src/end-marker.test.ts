import { describe, expect, test } from 'bun:test'
import { outcomeForProfile, stripEndCallMarker } from './end-marker.js'

describe('stripEndCallMarker', () => {
    test('plain marker ends without outcome', () => {
        const result = stripEndCallMarker('Добре, домовились. [END_CALL]')
        expect(result.shouldEnd).toBe(true)
        expect(result.outcome).toBe('')
        expect(result.text).toBe('Добре, домовились.')
    })

    test('marker with an outcome', () => {
        const result = stripEndCallMarker('Чудово [END_CALL:success]')
        expect(result.shouldEnd).toBe(true)
        expect(result.outcome).toBe('success')
        expect(result.text).toBe('Чудово')
    })

    test('marker with spaces and case', () => {
        const result = stripEndCallMarker('Бувай [end_call : refusal ]')
        expect(result.shouldEnd).toBe(true)
        expect(result.outcome).toBe('refusal')
        expect(result.text).toBe('Бувай')
    })

    test('unknown suffix ends with empty outcome', () => {
        const result = stripEndCallMarker('До зустрічі [END_CALL:maybe]')
        expect(result.shouldEnd).toBe(true)
        expect(result.outcome).toBe('')
    })

    test('no marker leaves text unchanged', () => {
        const result = stripEndCallMarker('Звичайна репліка')
        expect(result.shouldEnd).toBe(false)
        expect(result.outcome).toBe('')
        expect(result.text).toBe('Звичайна репліка')
    })

    test('a tool call spoken as text ends the call and leaves the transcript clean', () => {
        const result = stripEndCallMarker('Добре, до побачення.end_call{outcome:ref')
        expect(result.shouldEnd).toBe(true)
        expect(result.outcome).toBe('refusal')
        expect(result.text).toBe('Добре, до побачення.')
    })

    test('function notation with an outcome is recognised', () => {
        const result = stripEndCallMarker('Домовились, чекаю договір. end_call(outcome=success)')
        expect(result.shouldEnd).toBe(true)
        expect(result.outcome).toBe('success')
        expect(result.text).toBe('Домовились, чекаю договір.')
    })

    test('a spoken END CALL label ends the call without an outcome', () => {
        const result = stripEndCallMarker('Все, бувайте. END CALL')
        expect(result.shouldEnd).toBe(true)
        expect(result.outcome).toBe('')
        expect(result.text).toBe('Все, бувайте.')
    })

    test('an ambiguous outcome prefix is not guessed', () => {
        expect(stripEndCallMarker('Бувайте end_call{outcome:t').outcome).toBe('')
    })

    test('ordinary words about ending a call are not treated as a marker', () => {
        const result = stripEndCallMarker('We can end the call later if you want.')
        expect(result.shouldEnd).toBe(false)
        expect(result.text).toBe('We can end the call later if you want.')
    })
})

describe('outcomeForProfile', () => {
    test('an interview marker keeps its interview outcome', () => {
        const result = stripEndCallMarker('Дякую, бриф зібрано. [END_CALL:complete]')
        expect(result.shouldEnd).toBe(true)
        expect(result.outcome).toBe('complete')
        expect(result.text).toBe('Дякую, бриф зібрано.')
        expect(outcomeForProfile(result.outcome, 'interview')).toBe('complete')
        expect(outcomeForProfile(stripEndCallMarker('[END_CALL:not_enough_data]').outcome, 'interview')).toBe(
            'not_enough_data',
        )
    })

    test('an outcome of another profile ends the call without one', () => {
        expect(outcomeForProfile('complete', 'counterpart')).toBe('')
        expect(outcomeForProfile('not_enough_data', 'counterpart')).toBe('')
        expect(outcomeForProfile('success', 'interview')).toBe('')
        expect(outcomeForProfile('refusal', 'counterpart')).toBe('refusal')
        expect(outcomeForProfile('', 'interview')).toBe('')
    })

    test('silence, abuse and the timer end an interview without a counterpart outcome', () => {
        expect(outcomeForProfile('refusal', 'interview')).toBe('')
        expect(outcomeForProfile('timeout', 'interview')).toBe('')
        expect(outcomeForProfile('timeout', 'counterpart')).toBe('timeout')
    })
})
