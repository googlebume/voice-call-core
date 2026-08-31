import { describe, expect, it } from 'bun:test'
import { buildResumeInstruction, resolveResumeTone } from './resume-reaction.js'

const base = {
    awaySeconds: 40,
    resumeCount: 1,
    previousLines: [] as readonly string[],
    remainingSeconds: 600,
}

describe('resolveResumeTone', () => {
    it('grades the tone by how long the client was left waiting', () => {
        expect(resolveResumeTone(59, 1)).toBe('mild')
        expect(resolveResumeTone(60, 1)).toBe('annoyed')
        expect(resolveResumeTone(180, 1)).toBe('annoyed')
        expect(resolveResumeTone(181, 1)).toBe('pressed')
    })

    it('escalates on a repeat walk-out even when each absence is short', () => {
        expect(resolveResumeTone(30, 2)).toBe('annoyed')
        expect(resolveResumeTone(90, 2)).toBe('pressed')
        expect(resolveResumeTone(200, 3)).toBe('pressed')
    })
})

describe('buildResumeInstruction', () => {
    it('tells the client to speak first without greeting again', () => {
        const instruction = buildResumeInstruction({ ...base, tone: 'mild' }, () => 0)

        expect(instruction).toContain('Заговори першим')
        expect(instruction).toContain('Не вітайся заново')
    })

    it('hands the model a frame, never a line to read out', () => {
        const instruction = buildResumeInstruction({ ...base, tone: 'annoyed' }, () => 0)

        // Пряма мова в лапках-ялинках означала б готову фразу для зачитування - саме те,
        // що робить реакцію завченою.
        expect(instruction).not.toMatch(/«[^»]+»/)
        expect(instruction).toContain('Одна репліка')
    })

    it('lists what was already said so the next return sounds different', () => {
        const instruction = buildResumeInstruction(
            { ...base, tone: 'annoyed', resumeCount: 2, previousLines: ['Ви ще там?'] },
            () => 0,
        )

        expect(instruction).toContain('Ви ще там?')
        expect(instruction).toContain('скажи інакше')
        expect(instruction).toContain('2-те його повернення')
    })

    it('mentions the shrinking clock only when time is actually short', () => {
        const pressed = buildResumeInstruction(
            { ...base, tone: 'pressed', remainingSeconds: 60 },
            () => 0,
        )
        const roomy = buildResumeInstruction(
            { ...base, tone: 'pressed', remainingSeconds: 600 },
            () => 0,
        )

        expect(pressed).toContain('Часу на розмову лишилось зовсім мало')
        expect(roomy).not.toContain('Часу на розмову лишилось зовсім мало')
    })

    it('never spells out the wait in numbers', () => {
        const instruction = buildResumeInstruction(
            { ...base, tone: 'pressed', awaySeconds: 245 },
            () => 0,
        )

        expect(instruction).not.toContain('245')
        expect(instruction).toContain('Не називай цифрами')
    })

    it('varies the frame between two returns with the same tone', () => {
        const first = buildResumeInstruction({ ...base, tone: 'annoyed' }, () => 0)
        const second = buildResumeInstruction({ ...base, tone: 'annoyed' }, () => 1)

        expect(first).not.toBe(second)
        expect(buildResumeInstruction({ ...base, tone: 'annoyed' }, () => 0)).toBe(first)
    })

    it('survives a picker that points outside the frame list', () => {
        expect(() => buildResumeInstruction({ ...base, tone: 'mild' }, () => 99)).not.toThrow()
        expect(() => buildResumeInstruction({ ...base, tone: 'mild' }, () => -5)).not.toThrow()
    })
})
