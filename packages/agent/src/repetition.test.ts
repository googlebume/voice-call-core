import { describe, expect, test } from 'bun:test'
import { RepetitionGuard } from './repetition.js'

describe('RepetitionGuard', () => {
    test('flags exact repetition', () => {
        const guard = new RepetitionGuard()
        guard.check('Це досить довга репліка для перевірки')
        const verdict = guard.check('Це досить довга репліка для перевірки')
        expect(verdict.repeated).toBe(true)
        expect(verdict.similarity).toBeGreaterThanOrEqual(0.62)
    })

    test('allows paraphrased reply', () => {
        const guard = new RepetitionGuard()
        guard.check('Мені потрібен час, щоб обговорити це з командою')
        const verdict = guard.check('Я обговорю це з колегами і повернусь з відповіддю')
        expect(verdict.repeated).toBe(false)
    })

    test('ignores short replies', () => {
        const guard = new RepetitionGuard()
        guard.check('Так')
        const verdict = guard.check('Так')
        expect(verdict.repeated).toBe(false)
    })

    test('keeps only the recent window', () => {
        const guard = new RepetitionGuard(2)
        guard.check('Перша унікальна репліка про бюджет команди')
        guard.check('Друга зовсім інша репліка про терміни постачання')
        guard.check('Третя репліка про гарантійні зобовʼязання постачальника')
        const verdict = guard.check('Перша унікальна репліка про бюджет команди')
        expect(verdict.repeated).toBe(false)
    })
})
