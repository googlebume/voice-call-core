import * as openai from '@livekit/agents-plugin-openai'
import type { AgentSessionConfig } from './session-config.js'

export function createRealtimeModel(cfg: AgentSessionConfig): openai.realtime.RealtimeModel {
    const apiKey = process.env['OPENAI_API_KEY']
    if (apiKey === undefined || apiKey.trim() === '') {
        throw new Error('OPENAI_API_KEY is required to create RealtimeModel')
    }

    return new openai.realtime.RealtimeModel({
        apiKey,
        model: cfg.realtimeModel,
        voice: cfg.realtimeVoice,
        temperature: cfg.temperature,
        speed: cfg.speed,
        turnDetection: {
            type: 'server_vad',
            prefix_padding_ms: cfg.vadPrefixPaddingMs,
            silence_duration_ms: cfg.vadSilenceMs,
        },
    })
}
