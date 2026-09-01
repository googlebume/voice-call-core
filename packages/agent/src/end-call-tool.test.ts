import { describe, expect, mock, test } from 'bun:test'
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

describe('createEndCallTool', () => {
    test('reports the outcome the model chose', async () => {
        const onEndCall = mock()
        const tool = createEndCallTool({ sessionId: 's1', onEndCall })

        const result = await tool.execute(
            { outcome: 'deal' },
            toolOptions({ waitForPlayout: async () => undefined }),
        )

        expect(onEndCall).toHaveBeenCalledTimes(1)
        expect(onEndCall).toHaveBeenCalledWith('deal')
        expect(result).toBe('ok')
    })

    test('lets the farewell finish playing before it signals the hangup', async () => {
        const order: string[] = []
        const onEndCall = mock(() => {
            order.push('hangup')
        })
        const tool = createEndCallTool({ sessionId: 's1', onEndCall })

        await tool.execute(
            { outcome: 'refusal' },
            toolOptions({
                waitForPlayout: async () => {
                    order.push('playout')
                },
            }),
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

        await tool.execute(
            { outcome: 'refusal' },
            toolOptions({
                waitForPlayout: async () => {
                    order.push('interrupted-playout')
                },
                interrupted: true,
                generateReply,
            }),
        )

        expect(order).toEqual(['interrupted-playout', 'closing-playout', 'hangup'])
        // The retry must not be cut short again, and must not re-enter this tool.
        expect(generateReply).toHaveBeenCalledWith(
            expect.objectContaining({ allowInterruptions: false, toolChoice: 'none' }),
        )
    })

    test('does not add a closing turn when the farewell played out in full', async () => {
        const generateReply = mock()
        const tool = createEndCallTool({ sessionId: 's1', onEndCall: mock() })

        await tool.execute(
            { outcome: 'deal' },
            toolOptions({ waitForPlayout: async () => undefined, generateReply }),
        )

        expect(generateReply).not.toHaveBeenCalled()
    })

    test('still ends the call when waiting for the playout fails', async () => {
        const onEndCall = mock()
        const tool = createEndCallTool({ sessionId: 's1', onEndCall })

        const result = await tool.execute(
            { outcome: 'timeout' },
            toolOptions({
                waitForPlayout: async () => {
                    throw new Error('no active generation is running')
                },
            }),
        )

        expect(onEndCall).toHaveBeenCalledWith('timeout')
        expect(result).toBe('ok')
    })

    // A refused hangup has to reach the model: told nothing, it says goodbye once and then sits
    // in silence waiting for a call that never ended.
    test('tells the model the call carries on when the hangup is turned down', async () => {
        const tool = createEndCallTool({ sessionId: 's1', onEndCall: () => 'deferred' })

        const result = await tool.execute(
            { outcome: 'refusal' },
            toolOptions({ waitForPlayout: async () => undefined }),
        )

        expect(result).not.toBe('ok')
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

        expect(resultEn).not.toBe('ok')
        expect(String(resultEn)).toContain('The call is NOT ended')
    })

    test('description tells the model this must stay silent', () => {
        const tool = createEndCallTool({ sessionId: 's1', onEndCall: mock() })
        expect(tool.description.toLowerCase()).toContain('never say')
    })
})
