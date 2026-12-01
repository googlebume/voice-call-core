import { describe, expect, test } from 'bun:test'
import { outcomeForMode, stripEndCallMarker } from './end-marker.js'

describe('stripEndCallMarker', () => {
    test('plain marker ends without outcome', () => {
        const result = stripEndCallMarker('Добре, домовились. [END_CALL]')
        expect(result.shouldEnd).toBe(true)
        expect(result.outcome).toBe('')
        expect(result.text).toBe('Добре, домовились.')
    })

    test('marker with deal outcome', () => {
        const result = stripEndCallMarker('Чудово [END_CALL:deal]')
        expect(result.shouldEnd).toBe(true)
        expect(result.outcome).toBe('deal')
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
        const result = stripEndCallMarker('Домовились, чекаю договір. end_call(outcome=deal)')
        expect(result.shouldEnd).toBe(true)
        expect(result.outcome).toBe('deal')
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

describe('outcomeForMode', () => {
    test('an authoring marker keeps its interview outcome', () => {
        const result = stripEndCallMarker('Дякую, бриф зібрано. [END_CALL:brief_ready]')
        expect(result.shouldEnd).toBe(true)
        expect(result.outcome).toBe('brief_ready')
        expect(result.text).toBe('Дякую, бриф зібрано.')
        expect(outcomeForMode(result.outcome, 'authoring')).toBe('brief_ready')
        expect(outcomeForMode(stripEndCallMarker('[END_CALL:not_enough_data]').outcome, 'authoring')).toBe(
            'not_enough_data',
        )
    })

    test('an outcome of another mode ends the call without one', () => {
        expect(outcomeForMode('brief_ready', 'training')).toBe('')
        expect(outcomeForMode('not_enough_data', 'free')).toBe('')
        expect(outcomeForMode('deal', 'authoring')).toBe('')
        expect(outcomeForMode('refusal', 'exam')).toBe('refusal')
        expect(outcomeForMode('', 'authoring')).toBe('')
    })

    test('silence, abuse and the timer end an interview without a training outcome', () => {
        expect(outcomeForMode('refusal', 'authoring')).toBe('')
        expect(outcomeForMode('timeout', 'authoring')).toBe('')
        expect(outcomeForMode('timeout', 'training')).toBe('timeout')
    })
})
