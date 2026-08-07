import { describe, expect, mock, test } from 'bun:test'
import { createEndCallTool } from './end-call-tool.js'

function toolOptions(waitForPlayout: () => Promise<void>) {
    return { ctx: { waitForPlayout } } as never
}

describe('createEndCallTool', () => {
    test('reports the outcome the model chose', async () => {
        const onEndCall = mock()
        const tool = createEndCallTool({ sessionId: 's1', onEndCall })

        const result = await tool.execute({ outcome: 'deal' }, toolOptions(async () => undefined))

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
            toolOptions(async () => {
                order.push('playout')
            }),
        )

        expect(order).toEqual(['playout', 'hangup'])
    })

    test('still ends the call when waiting for the playout fails', async () => {
        const onEndCall = mock()
        const tool = createEndCallTool({ sessionId: 's1', onEndCall })

        const result = await tool.execute(
            { outcome: 'timeout' },
            toolOptions(async () => {
                throw new Error('no active generation is running')
            }),
        )

        expect(onEndCall).toHaveBeenCalledWith('timeout')
        expect(result).toBe('ok')
    })

    test('description tells the model this must stay silent', () => {
        const tool = createEndCallTool({ sessionId: 's1', onEndCall: mock() })
        expect(tool.description.toLowerCase()).toContain('never say')
    })
})
