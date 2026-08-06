import { describe, expect, mock, test } from 'bun:test'
import { createEndCallTool } from './end-call-tool.js'

describe('createEndCallTool', () => {
    test('reports the outcome the model chose', async () => {
        const onEndCall = mock()
        const tool = createEndCallTool({ onEndCall })

        const result = await tool.execute({ outcome: 'deal' }, {} as never)

        expect(onEndCall).toHaveBeenCalledTimes(1)
        expect(onEndCall).toHaveBeenCalledWith('deal')
        expect(result).toBe('ok')
    })

    test('description tells the model this must stay silent', () => {
        const tool = createEndCallTool({ onEndCall: mock() })
        expect(tool.description.toLowerCase()).toContain('never say')
    })
})
