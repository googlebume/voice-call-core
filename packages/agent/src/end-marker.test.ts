import { describe, expect, test } from 'bun:test'
import { stripEndCallMarker } from './end-marker.js'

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
})
