import { afterEach, describe, expect, mock, test } from 'bun:test'
import { buildAgentInstructions } from './agent-instructions.js'
import { loadConfig, type WorkerConfig } from './config.js'
import { createEndCallTool } from './end-call-tool.js'
import { outcomeForProfile, readOutcomes, stripEndCallMarker } from './end-marker.js'
import { configurePrompts, resetPrompts } from './prompts.js'
import { prewarmsRealtime } from './phone.js'
import { registerRealtimeProvider, unregisterRealtimeProvider } from './providers.js'
import { createRealtimeModel } from './realtime-model.js'
import { fetchSessionConfig, lookupKnowledgeBase, parseAgentConfig, reportEvent, type SessionBackend } from './session-config.js'
import { createSessionTools } from './session-tools.js'

const payload = {
    session_id: 's1',
    locale: 'uk',
    system_prompt: 'You are a support agent.',
    realtime_model: 'my-model',
    voice_provider: 'mine',
    transcribe_model: 't',
    realtime_voice: 'v',
    temperature: 0.8,
    speed: 1,
    vad_silence_ms: 500,
    vad_prefix_padding_ms: 300,
    greeting_mode: 'agent_first',
}

afterEach(() => {
    resetPrompts()
    unregisterRealtimeProvider('mine')
})

describe('prompt overrides', () => {
    test('a host text replaces the built-in one and knows the profile and locale', () => {
        configurePrompts({ callGuidance: (builtIn, ctx) => `${ctx.profile}/${ctx.locale} ${builtIn.length > 0}` })
        expect(buildAgentInstructions('Host.', { profile: 'assistant', locale: 'de' })).toBe('Host.\n\nassistant/de true')
    })

    test('an empty text removes the section', () => {
        configurePrompts({ callGuidance: '' })
        expect(buildAgentInstructions('Host.')).toBe('Host.')
    })
})

describe('custom providers', () => {
    test('a registered factory builds the model and keeps its session options', () => {
        const model = { label: 'mine' }
        registerRealtimeProvider('mine', () => ({
            llm: model as never,
            sessionOptions: { userAwayTimeout: 5 } as never,
            handle: { canGenerateReply: false },
        }))
        const config = parseAgentConfig(payload, 's1')
        const handle = createRealtimeModel(config, {} as WorkerConfig)
        expect(handle.llm).toBe(model as never)
        expect(handle.provider).toBe('mine')
        expect(handle.model).toBe('my-model')
        expect(handle.canGenerateReply).toBe(false)
        expect(handle.sessionOptions).toEqual({ userAwayTimeout: 5 } as never)
    })

    test('is not opened while the phone still rings: its price is unknown', () => {
        registerRealtimeProvider('mine', () => ({ llm: {} as never }))
        expect(prewarmsRealtime({ provider: 'mine', realtimeModel: 'm' })).toBe(false)
        expect(prewarmsRealtime({ provider: 'gemini', realtimeModel: 'gemini-3.8-live' })).toBe(true)
        expect(prewarmsRealtime({ provider: 'openai', realtimeModel: 'gpt-live-1' })).toBe(false)
    })

    test('an unregistered provider is refused instead of silently becoming OpenAI', () => {
        expect(() => parseAgentConfig(payload, 's1')).toThrow()
    })
})

describe('custom outcomes', () => {
    const outcomes = readOutcomes([
        { id: 'booked', description: 'the visit is booked' },
        { id: 'callback', description: 'call back later' },
    ])

    test('the tool offers exactly the outcomes of the host', () => {
        const tool = createEndCallTool({ sessionId: 's1', outcomes, onEndCall: mock() })
        const schema = tool.parameters as unknown as { safeParse: (v: unknown) => { success: boolean } }
        expect(schema.safeParse({ outcome: 'booked' }).success).toBe(true)
        expect(schema.safeParse({ outcome: 'success' }).success).toBe(false)
    })

    test('a spoken marker and a foreign outcome are mapped onto them', () => {
        expect(stripEndCallMarker('Bye [END_CALL:booked]', ['booked', 'callback']).outcome).toBe('booked')
        expect(outcomeForProfile('success', 'assistant', outcomes)).toBe('')
        expect(outcomeForProfile('callback', 'assistant', outcomes)).toBe('callback')
    })
})

describe('own backend', () => {
    test('replaces HTTP for the config, the events and the knowledge lookup', async () => {
        registerRealtimeProvider('mine', () => ({ llm: {} as never }))
        const events: string[] = []
        const backend: SessionBackend = {
            fetchConfig: async () => payload,
            sendEvent: async (_id, event) => {
                events.push(event.event)
            },
            lookupKnowledge: async (_id, query) => [`about ${query}`],
        }
        Object.assign(process.env, {
            LIVEKIT_URL: 'wss://livekit.example.com',
            LIVEKIT_API_KEY: 'key',
            LIVEKIT_API_SECRET: 'secret',
            LIVEKIT_AGENT_NAME: 'agent',
        })
        const config = loadConfig({ backend })
        expect((await fetchSessionConfig(config, 's1')).systemPrompt).toBe('You are a support agent.')
        await reportEvent(config, 's1', { event: 'started', occurred_at: new Date().toISOString() })
        expect(events).toEqual(['started'])
        expect((await lookupKnowledgeBase(config, 's1', 'price', 3)).fragments).toEqual(['about price'])
    })
})

describe('host tools', () => {
    test('are added, but cannot replace the hangup of the runtime', () => {
        const mine = {} as never
        const tools = createSessionTools({
            config: {} as WorkerConfig,
            sessionConfig: { sessionId: 's1', locale: 'en', profile: 'assistant', kbLookupEnabled: false, kbLookupMaxCalls: 0 },
            onEndCall: () => 'committed',
            finishInterruptedFarewell: false,
            isPaused: () => false,
            custom: { book_visit: mine, end_call: mine },
        })
        expect(Object.keys(tools).sort()).toEqual(['book_visit', 'end_call'])
        expect(tools['end_call']).not.toBe(mine)
    })
})
