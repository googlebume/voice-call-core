import { describe, expect, test } from 'bun:test'
import { ManagerSilenceWatch, managerSilenceEnd, managerSilencePrompt } from './manager-silence.js'
import { ManagerSilenceRunner } from './manager-silence-runtime.js'
import type { PromptedSpeech } from './speech-prompt.js'

interface FakeSpeech extends PromptedSpeech {
    instruction: string
    interrupted: boolean
    finish: () => void
}

function harness(maxPrompts = 2) {
    let now = 0
    let paused = false
    let hangupCommitted = false
    const spoken: FakeSpeech[] = []
    let ended = 0
    const watch = new ManagerSilenceWatch({ silenceMs: 7_000, maxPrompts, now: () => now })
    const runner = new ManagerSilenceRunner({
        watch,
        locale: 'uk',
        sessionId: 's1',
        isBlocked: () => paused || runner.speaking,
        promptSpeech: (instruction) => {
            let resolve: () => void = () => undefined
            const done = new Promise<void>((settle) => {
                resolve = settle
            })
            const speech: FakeSpeech = {
                instruction,
                interrupted: false,
                finish: resolve,
                waitForPlayout: () => done,
                interrupt() {
                    speech.interrupted = true
                    resolve()
                },
            }
            spoken.push(speech)
            return speech
        },
        isHangupCommitted: () => hangupCommitted,
        endCall: () => {
            hangupCommitted = true
            ended += 1
        },
    })
    return {
        watch,
        runner,
        spoken,
        advance: (ms: number) => {
            now += ms
        },
        pause: () => {
            paused = true
            runner.cancel()
        },
        resume: () => {
            paused = false
            watch.restartAfterPause()
        },
        get ended() {
            return ended
        },
    }
}

async function tickEverySecond(h: ReturnType<typeof harness>, seconds: number): Promise<void> {
    for (let i = 0; i < seconds; i += 1) {
        h.advance(1_000)
        await h.runner.tick()
    }
}

async function flush(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('ManagerSilenceRunner', () => {
    test('поза паузою нагадує, а після всіх нагадувань завершує дзвінок', async () => {
        const h = harness()
        h.watch.armAfterAgentTurn()
        h.advance(7_000)
        const first = h.runner.tick()
        expect(h.spoken[0]?.instruction).toBe(managerSilencePrompt('uk', 1))
        h.spoken[0]?.finish()
        await first
        h.advance(7_000)
        const second = h.runner.tick()
        expect(h.spoken[1]?.instruction).toBe(managerSilencePrompt('uk', 2))
        h.spoken[1]?.finish()
        await second
        h.advance(7_000)
        const last = h.runner.tick()
        expect(h.spoken[2]?.instruction).toBe(managerSilenceEnd('uk'))
        h.spoken[2]?.finish()
        await last
        expect(h.ended).toBe(1)
    })

    test('на паузі нагадування не звучить, скільки б вона не тривала', async () => {
        const h = harness()
        h.watch.armAfterAgentTurn()
        h.advance(5_000)
        h.pause()
        await tickEverySecond(h, 600)
        expect(h.spoken).toHaveLength(0)
        expect(h.ended).toBe(0)
    })

    test('після resume відлік з нуля: нагадування лише після повного інтервалу', async () => {
        const h = harness()
        h.watch.armAfterAgentTurn()
        h.advance(6_500)
        h.pause()
        await tickEverySecond(h, 120)
        h.resume()
        await tickEverySecond(h, 6)
        expect(h.spoken).toHaveLength(0)
        h.advance(1_000)
        void h.runner.tick()
        expect(h.spoken).toHaveLength(1)
        expect(h.spoken[0]?.instruction).toBe(managerSilencePrompt('uk', 1))
    })

    test('пауза посеред нагадування обриває його, наступне - лише через повний інтервал після resume', async () => {
        const h = harness()
        h.watch.armAfterAgentTurn()
        h.advance(7_000)
        const run = h.runner.tick()
        expect(h.spoken).toHaveLength(1)
        h.pause()
        await run
        expect(h.spoken[0]?.interrupted).toBe(true)
        await tickEverySecond(h, 60)
        expect(h.spoken).toHaveLength(1)
        h.resume()
        await tickEverySecond(h, 6)
        expect(h.spoken).toHaveLength(1)
        h.advance(1_000)
        void h.runner.tick()
        expect(h.spoken).toHaveLength(2)
        expect(h.spoken[1]?.instruction).toBe(managerSilencePrompt('uk', 2))
    })

    test('пауза під час прощальної репліки мовчання не кладе слухавку', async () => {
        const h = harness()
        h.watch.armAfterAgentTurn()
        for (let attempt = 0; attempt < 2; attempt += 1) {
            h.advance(7_000)
            const run = h.runner.tick()
            h.spoken[attempt]?.finish()
            await run
        }
        h.advance(7_000)
        const farewell = h.runner.tick()
        expect(h.spoken[2]?.instruction).toBe(managerSilenceEnd('uk'))
        h.pause()
        await farewell
        await flush()
        expect(h.ended).toBe(0)
        await tickEverySecond(h, 60)
        expect(h.spoken).toHaveLength(3)
        expect(h.ended).toBe(0)
    })

    test('після resume, що скасував прощання, спершу ще одне нагадування, потім завершення', async () => {
        const h = harness()
        h.watch.armAfterAgentTurn()
        for (let attempt = 0; attempt < 2; attempt += 1) {
            h.advance(7_000)
            const run = h.runner.tick()
            h.spoken[attempt]?.finish()
            await run
        }
        h.advance(7_000)
        const farewell = h.runner.tick()
        h.pause()
        await farewell
        h.resume()
        await tickEverySecond(h, 6)
        expect(h.spoken).toHaveLength(3)
        h.advance(1_000)
        const reminder = h.runner.tick()
        expect(h.spoken[3]?.instruction).toBe(managerSilencePrompt('uk', 2))
        h.spoken[3]?.finish()
        await reminder
        expect(h.ended).toBe(0)
        h.advance(7_000)
        const end = h.runner.tick()
        expect(h.spoken[4]?.instruction).toBe(managerSilenceEnd('uk'))
        h.spoken[4]?.finish()
        await end
        expect(h.ended).toBe(1)
    })

    test('cancel без активного нагадування нічого не робить', () => {
        const h = harness()
        expect(h.runner.cancel()).toBe(false)
    })
})
