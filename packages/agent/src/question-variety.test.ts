import { describe, expect, test } from 'bun:test'
import { extractQuestions } from './question-variety.js'

describe('extractQuestions', () => {
    test('returns nothing for a statement', () => {
        expect(extractQuestions('Це задорого для нас. Ми вже маємо постачальника.')).toEqual([])
    })

    test('picks every question out of a mixed turn', () => {
        expect(
            extractQuestions('Дорого. А що саме входить у ціну? І хто робить наступний крок?'),
        ).toEqual(['А що саме входить у ціну', 'І хто робить наступний крок'])
    })

    test('drops the statement that precedes a question', () => {
        expect(extractQuestions('Ми це вже пробували. Чому цього разу спрацює?')).toEqual([
            'Чому цього разу спрацює',
        ])
    })

    test('ignores a trailing question mark with no question in front of it', () => {
        expect(extractQuestions('   ?')).toEqual([])
    })
})
