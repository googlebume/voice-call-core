import { describe, expect, test } from 'bun:test'
import { looksLikeFarewell, looksLikeManagerEnding } from './farewell.js'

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

describe('looksLikeManagerEnding', () => {
    test('detects an explicit ask to finish the exercise', () => {
        expect(looksLikeManagerEnding('Давай закінчимо, дякую.')).toBe(true)
        expect(looksLikeManagerEnding('Давайте завершимо розмову.')).toBe(true)
        expect(looksLikeManagerEnding('На цьому все.')).toBe(true)
        expect(looksLikeManagerEnding("Let's wrap up.")).toBe(true)
    })

    test('detects a manager farewell as the same request', () => {
        expect(looksLikeManagerEnding('Добре, до побачення.')).toBe(true)
    })

    test('ignores ordinary mid-call thanks', () => {
        expect(looksLikeManagerEnding('Дякую, розкажіть ще про ціну.')).toBe(false)
        expect(looksLikeManagerEnding('Це цікаво, продовжуйте.')).toBe(false)
    })
})
