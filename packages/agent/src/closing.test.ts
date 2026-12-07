import { describe, expect, test } from 'bun:test'
import { ClosingSupervisor, wrapUpInstruction } from './closing.js'

const POLICY = { wrapUpAfterSeconds: 48, overtimeAfterSeconds: 60, endBySeconds: 70 }

describe('ClosingSupervisor', () => {
    test('stays out of the way until the timer turns yellow', () => {
        const supervisor = new ClosingSupervisor(POLICY)

        expect(supervisor.check(0).kind).toBe('none')
        expect(supervisor.check(47).kind).toBe('none')
        expect(supervisor.phase).toBe('open')
    })

    test('starts landing the call at the wrap-up point', () => {
        const supervisor = new ClosingSupervisor(POLICY)

        expect(supervisor.check(48)).toEqual({ kind: 'wrap_up', attempt: 1 })
        expect(supervisor.phase).toBe('closing')
    })

    test('reaches the final step before the end-by deadline', () => {
        const supervisor = new ClosingSupervisor(POLICY)
        const pushes: number[] = []

        for (let second = 0; second <= 70; second += 1) {
            if (supervisor.check(second).kind === 'wrap_up') {
                pushes.push(second)
            }
        }

        expect(pushes).toEqual([48, 57, 65])
    })

    test('keeps insisting on the final step and never ends the call itself', () => {
        const supervisor = new ClosingSupervisor(POLICY)

        supervisor.check(48)
        supervisor.check(57)
        supervisor.check(65)
        expect(supervisor.check(70).kind).toBe('none')
        expect(supervisor.check(75)).toEqual({ kind: 'wrap_up', attempt: 4 })
        expect(supervisor.check(84).kind).toBe('none')
        expect(supervisor.check(85)).toEqual({ kind: 'wrap_up', attempt: 5 })
        expect(wrapUpInstruction(5)).toBe(wrapUpInstruction(3))
    })

    test('jumps straight to the step that is due after a resume instead of replaying the ladder', () => {
        const supervisor = new ClosingSupervisor({ wrapUpAfterSeconds: 1, overtimeAfterSeconds: 1, endBySeconds: 20 })

        expect(supervisor.check(18)).toEqual({ kind: 'wrap_up', attempt: 3 })
        expect(supervisor.check(19).kind).toBe('none')
        expect(supervisor.check(28)).toEqual({ kind: 'wrap_up', attempt: 4 })
    })

    test('knows when the end-by deadline has passed', () => {
        const supervisor = new ClosingSupervisor(POLICY)

        expect(supervisor.isPastEndBy(69)).toBe(false)
        expect(supervisor.isPastEndBy(70)).toBe(true)
        expect(new ClosingSupervisor({ wrapUpAfterSeconds: 120, overtimeAfterSeconds: 120, endBySeconds: 0 }).isPastEndBy(900)).toBe(false)
    })

    test('falls back to periodic escalation without an end-by deadline', () => {
        const supervisor = new ClosingSupervisor({
            wrapUpAfterSeconds: 120,
            overtimeAfterSeconds: 120,
            endBySeconds: 0,
            escalateEverySeconds: 30,
        })

        expect(supervisor.check(120).kind).toBe('wrap_up')
        expect(supervisor.check(135).kind).toBe('none')
        expect(supervisor.check(150)).toEqual({ kind: 'wrap_up', attempt: 2 })
    })

    test('reports overtime only past the planned length, not from the wrap-up point', () => {
        const supervisor = new ClosingSupervisor(POLICY)

        expect(supervisor.isOvertime(50)).toBe(false)
        expect(supervisor.isOvertime(60)).toBe(true)
    })

    test('free training wraps up without ever being overtime', () => {
        const supervisor = new ClosingSupervisor({ wrapUpAfterSeconds: 576, overtimeAfterSeconds: 0, endBySeconds: 700 })

        expect(supervisor.check(576).kind).toBe('wrap_up')
        expect(supervisor.isOvertime(719)).toBe(false)
    })
})

describe('wrapUpInstruction', () => {
    test('gets more insistent with each attempt', () => {
        const first = wrapUpInstruction(1)
        const second = wrapUpInstruction(2)
        const third = wrapUpInstruction(3)

        expect(new Set([first, second, third]).size).toBe(3)
        expect(first).not.toContain('вичерпано')
        expect(first).toContain('говори першим')
        expect(first).toContain('НЕ завершуй дзвінок цією')
        expect(second).toContain('придумай')
        expect(second).toContain('ніколи не кажи, що завершуєш через брак фактів')
        expect(third).toContain('Тепер завершуй')
        expect(third).toContain('вимовив останню репліку до кінця')
        expect(third).toContain('Не чекай згоди менеджера')
    })

    test('holds at the last wording instead of running out', () => {
        expect(wrapUpInstruction(9)).toBe(wrapUpInstruction(3))
        expect(wrapUpInstruction(0)).toBe(wrapUpInstruction(1))
    })

    test('returns instructions for other locales', () => {
        const enFirst = wrapUpInstruction(1, 'en')
        expect(enFirst).toContain('speak first')
        expect(enFirst).toContain('do NOT end the call with this remark')

        const frSecond = wrapUpInstruction(2, 'fr')
        expect(frSecond).toContain('Le temps est presque écoulé')

        const deThird = wrapUpInstruction(3, 'de')
        expect(deThird).toContain('Jetzt beende das Gespräch')

        const itFirst = wrapUpInstruction(1, 'it')
        expect(itFirst).toContain('parla per primo')

        const esSecond = wrapUpInstruction(2, 'es')
        expect(esSecond).toContain('El tiempo casi se ha agotado')
    })
})

describe('wrapUpInstruction for a course interview', () => {
    const locales = ['uk', 'en', 'fr', 'de', 'it', 'es'] as const

    test('Olesia warns without a recap and ends with brief_ready, never with a client excuse', () => {
        for (const locale of locales) {
            const first = wrapUpInstruction(1, locale, 'authoring')
            const last = wrapUpInstruction(3, locale, 'authoring')

            expect(first).not.toBe(wrapUpInstruction(1, locale))
            expect(last).toContain('brief_ready')
            expect(last).toContain('not_enough_data')
            expect(wrapUpInstruction(9, locale, 'authoring')).toBe(last)
        }
        const uk = wrapUpInstruction(1, 'uk', 'authoring')
        expect(uk).toContain('Нічого не підсумовуй')
        expect(uk).not.toContain('підсумуй почуте')
        expect(wrapUpInstruction(1, 'en', 'authoring')).toContain('Do not recap')
        expect(uk).not.toContain('побутову причину')
        expect(uk).not.toContain('домовлене')
    })
})
