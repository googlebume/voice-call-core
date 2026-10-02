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

    test('a transient server close reconnects instead of killing the call', () => {
        const source = geminiRealtimeSource()

        expect(source).toContain('const transient = [1001, 1006, 1011, 1013].includes(event.code) || entityLost;')
        expect(source).toMatch(/if \(transient\) \{\n\s*this\.markRestartNeeded\(\);/)
        expect(source).toContain('retryable: transient,')
    })

    test('a live session lost by the server reconnects without its stale resumption handle', () => {
        const source = geminiRealtimeSource()

        expect(source).toContain(
            'const entityLost = event.code === 1008 && !!this.sessionResumptionHandle && (event.reason || "").includes("Requested entity was not found");',
        )
        expect(source).toMatch(/if \(entityLost\) \{\n\s*this\.sessionResumptionHandle = void 0;/)
    })

    test('a resumed Gemini session does not replay history as an unfinished turn', () => {
        const source = geminiRealtimeSource()

        expect(source).toContain('if (turns.length > 0 && !this.sessionResumptionHandle) {')
    })

    test('the model can prompt its live session with realtime text', () => {
        const source = geminiRealtimeSource()

        expect(source).toContain('this.activeRealtimeSession = session;')
        expect(source).toContain('sendRealtimeText(text) {')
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

    test('thinking tokens are reported as output text so their cost is counted', () => {
        const source = geminiRealtimeSource()

        expect(source).toMatch(
            /outputTokenDetails: this\.withThoughtTokens\(\n\s*this\.tokenDetailsMap\(usage\.responseTokensDetails\),\n\s*usage\.thoughtsTokenCount/,
        )
        expect(source).toContain('textTokens: details.textTokens + (thoughtsTokenCount || 0)')
    })
})
