import { describe, expect, test } from 'bun:test'
import { looksLikeFarewell } from './farewell.js'

describe('looksLikeFarewell', () => {
    test('detects direct farewell phrases', () => {
        expect(looksLikeFarewell('Тоді до побачення!')).toBe(true)
        expect(looksLikeFarewell('На все добре.')).toBe(true)
        expect(looksLikeFarewell('Гарного дня вам.')).toBe(true)
    })

    test('detects agreement with closing signal', () => {
        expect(looksLikeFarewell('Дякую, домовились, надішліть пропозицію.')).toBe(true)
        expect(looksLikeFarewell('Чекаю на документи, дякую.')).toBe(true)
    })

    test('ignores mid-call agreement without closing', () => {
        expect(looksLikeFarewell('Домовились про зустріч у вівторок.')).toBe(false)
    })

    test('ignores unrelated text', () => {
        expect(looksLikeFarewell('Це занадто дорого для нас.')).toBe(false)
    })
})
