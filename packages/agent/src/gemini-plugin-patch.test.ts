import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

function geminiRealtimeSource(): string {
    const entry = fileURLToPath(import.meta.resolve('@livekit/agents-plugin-google'))
    return readFileSync(join(dirname(entry), 'realtime', 'realtime_api.js'), 'utf8')
}

describe('patched @livekit/agents-plugin-google', () => {
    test('a server interruption ends the wait for an interrupted generation', () => {
        const source = geminiRealtimeSource()

        expect(source).toMatch(/serverContent\)[^\n]*interrupted\) \{\n\s*this\.earlyCompletionPending = false;/)
        expect(source).toContain('serverContent.generationComplete || serverContent.interrupted')
    })

    test('an abnormal server close reconnects through the upstream restart path', () => {
        const source = geminiRealtimeSource()
        const onClose = source.slice(source.indexOf('onclose: (event) => {'))
        const abnormalClose = onClose.slice(0, onClose.indexOf('} else {'))

        expect(abnormalClose).toContain('if (event.code !== WS_CLOSE_NORMAL) {')
        expect(abnormalClose).toMatch(/this\.#sessionError = error;\n\s*this\.markRestartNeeded\(true\);/)
        expect(source).toContain('if (!onError) this.freshSessionNeeded = true;')
        expect(source).not.toContain('const transient =')
    })

    test('a live session lost by the server reconnects without its stale resumption handle', () => {
        const source = geminiRealtimeSource()

        expect(source).toContain(
            'const entityLost = event.code === 1008 && !!this.sessionResumptionHandle && (event.reason || "").includes("Requested entity was not found");',
        )
        expect(source).toMatch(
            /if \(entityLost && !connected\.stale && !this\.#closed\) \{\n\s*this\.sessionResumptionHandle = void 0;\n\s*this\.resumptionChatCtx = void 0;\n\s*\}/,
        )
        expect(source.indexOf('const entityLost =')).toBeLessThan(source.indexOf('this.#sessionError = error;'))
    })

    test('a resumed Gemini session replays only the history added since its resumption handle', () => {
        const source = geminiRealtimeSource()

        expect(source).toContain('this.resumptionChatCtx = this._chatCtx.copy();')
        expect(source).toMatch(
            /if \(this\.sessionResumptionHandle && this\.resumptionChatCtx\) \{\n\s*replayCtx = llm\.ChatContext\.empty\(\);\n\s*const diffOps = llm\.computeChatCtxDiff\(this\.resumptionChatCtx, this\._chatCtx\);/,
        )
        expect(source).toContain('const [turns] = await replayCtx.copy({')
        expect(source).not.toContain('if (turns.length > 0 && !this.sessionResumptionHandle) {')
    })

    test('the model can prompt its live session with realtime text', () => {
        const source = geminiRealtimeSource()

        expect(source).toMatch(
            /const session = new RealtimeSession\(this, options\);\n\s*this\.#sessions\.add\(session\);\n\s*this\.activeRealtimeSession = session;/,
        )
        expect(source).toContain('sendRealtimeText(text) {')
        expect(source).toContain('session.sendClientEvent({ type: "realtime_input", value: { text } });')
    })

    test('server voice activity drives speech start so a new reply is not treated as an interruption', () => {
        const source = geminiRealtimeSource()

        expect(source).toContain('if (voiceActivityType === "ACTIVITY_START") {')
        expect(source).toMatch(/if \(!this\.serverVoiceActivity\) \{\n\s*this\.handleInputSpeechStarted\(\);/)
    })

    test('without server voice activity the first reply audio ends the manager speech', () => {
        const source = geminiRealtimeSource()

        expect(source).toMatch(
            /gen\._firstTokenTimestamp = Date\.now\(\);\n\s*if \(!this\.serverVoiceActivity\) \{\n\s*this\.handleInputSpeechStopped\(\);/,
        )
    })

    test('completion signals never open a new empty generation', () => {
        const source = geminiRealtimeSource()
        const isNewGeneration = source.slice(source.indexOf('isNewGeneration(response'))

        expect(isNewGeneration).toContain('serverContent.inputTranscription != null);')
        expect(isNewGeneration.slice(0, 600)).not.toContain('serverContent.turnComplete != null')
    })
})
