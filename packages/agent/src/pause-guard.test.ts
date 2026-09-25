import { describe, expect, test } from 'bun:test'
import {
    interruptPromptedSpeeches,
    interruptSpeechCreatedWhilePaused,
    mustSilenceWhilePaused,
} from './pause-guard.js'
import type { PromptedSpeech } from './speech-prompt.js'

function speech(): PromptedSpeech & { interrupts: number } {
    return {
        interrupts: 0,
        waitForPlayout: () => Promise.resolve(),
        interrupt() {
            this.interrupts += 1
        },
    }
}

describe('mustSilenceWhilePaused', () => {
    test('на паузі модель, що почала думати чи говорити, переривається', () => {
        expect(mustSilenceWhilePaused(true, 'thinking')).toBe(true)
        expect(mustSilenceWhilePaused(true, 'speaking')).toBe(true)
    })

    test('на паузі стани тиші не чіпаються', () => {
        expect(mustSilenceWhilePaused(true, 'listening')).toBe(false)
        expect(mustSilenceWhilePaused(true, 'idle')).toBe(false)
        expect(mustSilenceWhilePaused(true, 'initializing')).toBe(false)
    })

    test('поза паузою нічого не переривається', () => {
        expect(mustSilenceWhilePaused(false, 'thinking')).toBe(false)
        expect(mustSilenceWhilePaused(false, 'speaking')).toBe(false)
    })
})

describe('interruptSpeechCreatedWhilePaused', () => {
    function handle(allowInterruptions: boolean, interrupted = false) {
        return {
            allowInterruptions,
            interrupted,
            calls: 0,
            interrupt() {
                this.calls += 1
            },
        }
    }

    test('репліка, створена на паузі, скасовується ще до звуку', () => {
        const created = handle(true)
        expect(interruptSpeechCreatedWhilePaused(true, created)).toBe(true)
        expect(created.calls).toBe(1)
    })

    test('поза паузою репліка лишається', () => {
        const created = handle(true)
        expect(interruptSpeechCreatedWhilePaused(false, created)).toBe(false)
        expect(created.calls).toBe(0)
    })

    test('непереривну або вже перервану репліку не чіпає', () => {
        const locked = handle(false)
        const done = handle(true, true)
        expect(interruptSpeechCreatedWhilePaused(true, locked)).toBe(false)
        expect(interruptSpeechCreatedWhilePaused(true, done)).toBe(false)
        expect(locked.calls).toBe(0)
        expect(done.calls).toBe(0)
    })
})

describe('interruptPromptedSpeeches', () => {
    test('перериває кожну активну спонтанну репліку і пропускає порожні', () => {
        const nudge = speech()
        const closing = speech()
        expect(interruptPromptedSpeeches([nudge, null, closing])).toBe(2)
        expect(nudge.interrupts).toBe(1)
        expect(closing.interrupts).toBe(1)
    })

    test('помилка однієї репліки не заважає перервати решту', () => {
        const broken: PromptedSpeech = {
            waitForPlayout: () => Promise.resolve(),
            interrupt: () => {
                throw new Error('This generation handle does not allow interruptions')
            },
        }
        const nudge = speech()
        expect(interruptPromptedSpeeches([broken, nudge])).toBe(1)
        expect(nudge.interrupts).toBe(1)
    })
})
