import { describe, expect, test } from 'bun:test'
import { ClosingSupervisor, wrapUpInstruction } from './closing.js'

const POLICY = { wrapUpAfterSeconds: 120, hardStopSeconds: 180, escalateEverySeconds: 30 }

describe('ClosingSupervisor', () => {
    test('stays out of the way before the planned time is spent', () => {
        const supervisor = new ClosingSupervisor(POLICY)

        expect(supervisor.check(0).kind).toBe('none')
        expect(supervisor.check(119).kind).toBe('none')
        expect(supervisor.phase).toBe('open')
    })

    test('pushes the client to close once the planned time is up', () => {
        const supervisor = new ClosingSupervisor(POLICY)

        expect(supervisor.check(120)).toEqual({ kind: 'wrap_up', attempt: 1 })
        expect(supervisor.phase).toBe('closing')
    })

    test('escalates on its own schedule, not on every tick', () => {
        const supervisor = new ClosingSupervisor(POLICY)

        expect(supervisor.check(120).kind).toBe('wrap_up')
        // The caller ticks every few seconds; only the escalation interval may push again.
        expect(supervisor.check(135).kind).toBe('none')
        expect(supervisor.check(150)).toEqual({ kind: 'wrap_up', attempt: 2 })
    })

    test('never cuts a course call off, however long it runs', () => {
        // A course call has no ceiling: the client keeps being pushed to land it, and only the
        // client or the manager ends it.
        const supervisor = new ClosingSupervisor({ wrapUpAfterSeconds: 120, escalateEverySeconds: 30, hardStopSeconds: 0 })

        expect(supervisor.check(120).kind).toBe('wrap_up')
        expect(supervisor.check(600).kind).toBe('wrap_up')
        expect(supervisor.check(3600).kind).toBe('wrap_up')
    })

    test('still honours a ceiling when one is given', () => {
        const supervisor = new ClosingSupervisor(POLICY)

        supervisor.check(120)
        expect(supervisor.check(180)).toEqual({ kind: 'hard_stop' })
        expect(supervisor.phase).toBe('expired')
        // Nothing follows a hard stop - the session is already ending.
        expect(supervisor.check(200).kind).toBe('none')
    })

    test('never forces a close when the session has no planned length', () => {
        const supervisor = new ClosingSupervisor({ wrapUpAfterSeconds: 0, hardStopSeconds: 720 })

        expect(supervisor.check(300).kind).toBe('none')
        expect(supervisor.isOvertime(300)).toBe(false)
        // The system ceiling still applies to free training.
        expect(supervisor.check(720)).toEqual({ kind: 'hard_stop' })
    })

    test('reports overtime from the planned time onwards', () => {
        const supervisor = new ClosingSupervisor(POLICY)

        expect(supervisor.isOvertime(119)).toBe(false)
        expect(supervisor.isOvertime(120)).toBe(true)
    })
})

describe('wrapUpInstruction', () => {
    test('gets more insistent with each attempt', () => {
        const first = wrapUpInstruction(1)
        const second = wrapUpInstruction(2)
        const third = wrapUpInstruction(3)

        expect(new Set([first, second, third]).size).toBe(3)
        expect(first).toContain('говори першим')
        // The first push must not end the call: that is what made the client say one sentence
        // and hang up on itself.
        expect(first).toContain('НЕ завершуй дзвінок цією')
        // The reason for leaving is the client's to invent, and never a jab at the manager.
        expect(second).toContain('придумай')
        expect(second).toContain('ніколи не кажи, що завершуєш через брак фактів')
        expect(third).toContain('Тепер завершуй')
        expect(third).toContain('вимовив останню репліку до кінця')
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
        expect(frSecond).toContain('Le temps est écoulé depuis un moment')

        const deThird = wrapUpInstruction(3, 'de')
        expect(deThird).toContain('Jetzt beende das Gespräch')

        const itFirst = wrapUpInstruction(1, 'it')
        expect(itFirst).toContain('parla per primo')

        const esSecond = wrapUpInstruction(2, 'es')
        expect(esSecond).toContain('El tiempo se ha agotado')
    })
})
