import { describe, expect, mock, test } from 'bun:test'
import { voice } from '@livekit/agents'
import { createEndCallTool } from './end-call-tool.js'

interface FakeToolContext {
    waitForPlayout: () => Promise<void>
    interrupted?: boolean
    generateReply?: (options: unknown) => { waitForPlayout: () => Promise<void> }
}

function toolOptions({ waitForPlayout, interrupted = false, generateReply }: FakeToolContext) {
    return {
        ctx: {
            waitForPlayout,
            speechHandle: { interrupted },
            session: { generateReply },
        },
    } as never
}

async function expectHangup(run: Promise<unknown>): Promise<void> {
    await expect(run).rejects.toBeInstanceOf(voice.StopResponse)
}

describe('createEndCallTool', () => {
    test('reports the outcome the model chose', async () => {
        const onEndCall = mock()
        const tool = createEndCallTool({ sessionId: 's1', onEndCall })

        const result = tool.execute(
            { outcome: 'deal' },
            toolOptions({ waitForPlayout: async () => undefined }),
        )

        await expect(result).rejects.toBeInstanceOf(voice.StopResponse)
        expect(onEndCall).toHaveBeenCalledTimes(1)
        expect(onEndCall).toHaveBeenCalledWith('deal')
    })

    test('lets the farewell finish playing before it signals the hangup', async () => {
        const order: string[] = []
        const onEndCall = mock(() => {
            order.push('hangup')
        })
        const tool = createEndCallTool({ sessionId: 's1', onEndCall })

        await expectHangup(
            tool.execute(
                { outcome: 'refusal' },
                toolOptions({
                    waitForPlayout: async () => {
                        order.push('playout')
                    },
                }),
            ),
        )

        expect(order).toEqual(['playout', 'hangup'])
    })

    test('finishes a farewell the manager talked over before hanging up', async () => {
        const order: string[] = []
        const onEndCall = mock(() => {
            order.push('hangup')
        })
        const generateReply = mock(() => ({
            waitForPlayout: async () => {
                order.push('closing-playout')
            },
        }))
        const tool = createEndCallTool({ sessionId: 's1', onEndCall })

        await expectHangup(
            tool.execute(
                { outcome: 'refusal' },
                toolOptions({
                    waitForPlayout: async () => {
                        order.push('interrupted-playout')
                    },
                    interrupted: true,
                    generateReply,
                }),
            ),
        )

        expect(order).toEqual(['interrupted-playout', 'closing-playout', 'hangup'])
        // The retry must not be cut short again, and must not re-enter this tool.
        expect(generateReply).toHaveBeenCalledWith(
            expect.objectContaining({
                allowInterruptions: false,
                toolChoice: 'none',
            }),
        )
    })

    test('does not speak the rest of an interrupted farewell while the call is paused', async () => {
        const onEndCall = mock()
        const generateReply = mock()
        const tool = createEndCallTool({ sessionId: 's1', onEndCall, isPaused: () => true })

        await expectHangup(
            tool.execute(
                { outcome: 'refusal' },
                toolOptions({ waitForPlayout: async () => undefined, interrupted: true, generateReply }),
            ),
        )

        expect(generateReply).not.toHaveBeenCalled()
        expect(onEndCall).toHaveBeenCalledWith('refusal')
    })

    test('does not add a closing turn when the farewell played out in full', async () => {
        const generateReply = mock()
        const tool = createEndCallTool({ sessionId: 's1', onEndCall: mock() })

        await expectHangup(
            tool.execute(
                { outcome: 'deal' },
                toolOptions({ waitForPlayout: async () => undefined, generateReply }),
            ),
        )

        expect(generateReply).not.toHaveBeenCalled()
    })

    test('still ends the call when waiting for the playout fails', async () => {
        const onEndCall = mock()
        const tool = createEndCallTool({ sessionId: 's1', onEndCall })

        const result = tool.execute(
            { outcome: 'timeout' },
            toolOptions({
                waitForPlayout: async () => {
                    throw new Error('no active generation is running')
                },
            }),
        )

        await expect(result).rejects.toBeInstanceOf(voice.StopResponse)
        expect(onEndCall).toHaveBeenCalledWith('timeout')
    })

    // A refused hangup has to reach the model: told nothing, it says goodbye once and then sits
    // in silence waiting for a call that never ended.
    test('tells the model the call carries on when the hangup is turned down', async () => {
        const tool = createEndCallTool({
            sessionId: 's1',
            onEndCall: () => 'deferred',
        })

        const result = await tool.execute(
            { outcome: 'refusal' },
            toolOptions({ waitForPlayout: async () => undefined }),
        )

        expect(String(result)).toContain('НЕ завершено')
    })

    test('tells the model the call carries on in configured locale', async () => {
        const toolEn = createEndCallTool({
            sessionId: 's1',
            locale: 'en',
            onEndCall: () => 'deferred',
        })

        const resultEn = await toolEn.execute(
            { outcome: 'refusal' },
            toolOptions({ waitForPlayout: async () => undefined }),
        )

        expect(String(resultEn)).toContain('The call is NOT ended')
    })

    test('a committed hangup asks for no reply so the goodbye is not spoken twice', async () => {
        const tool = createEndCallTool({
            sessionId: 's1',
            onEndCall: () => 'committed',
        })

        await expectHangup(
            tool.execute({ outcome: 'refusal' }, toolOptions({ waitForPlayout: async () => undefined })),
        )
    })

    test('description tells the model this must stay silent', () => {
        const tool = createEndCallTool({ sessionId: 's1', onEndCall: mock() })
        expect(tool.description.toLowerCase()).toContain('never say')
    })

    test('a training call ends with a deal, a refusal or a timeout', () => {
        const tool = createEndCallTool({ sessionId: 's1', onEndCall: mock() })
        const schema = tool.parameters.shape.outcome
        expect(schema.options).toEqual(['deal', 'refusal', 'timeout'])
        expect(schema.description).toContain('deal')
    })

    test('an authoring interview ends only with brief_ready or not_enough_data', async () => {
        const onEndCall = mock()
        const tool = createEndCallTool({ sessionId: 's1', mode: 'authoring', onEndCall })
        const schema = tool.parameters.shape.outcome
        expect(schema.options).toEqual(['brief_ready', 'not_enough_data'])
        expect(schema.description).toContain('бриф готовий')
        expect(schema.description).toContain('замало даних')
        expect(tool.parameters.safeParse({ outcome: 'deal' }).success).toBe(false)

        await expectHangup(
            tool.execute({ outcome: 'brief_ready' }, toolOptions({ waitForPlayout: async () => undefined })),
        )
        expect(onEndCall).toHaveBeenCalledWith('brief_ready')
    })
})
