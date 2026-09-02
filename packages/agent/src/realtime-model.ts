import * as openai from '@livekit/agents-plugin-openai'
import type { AgentSessionConfig } from './session-config.js'
import { buildInputAudioTranscription } from './transcription.js'

export function createRealtimeModel(
    cfg: AgentSessionConfig,
    transcribeModel: string,
): openai.realtime.RealtimeModel {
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
        // Мова транскрипції прибита до локалі сесії. Дефолт плагіна лишає її на
        // авто-визначення, і STT на коротких репліках вигадує мову поза локалізацією.
        inputAudioTranscription: buildInputAudioTranscription(cfg.locale, transcribeModel),
        // Гарнітура/мікрофон ноутбука: пригнічений фоновий шум - менше приводів для
        // галюцинацій STT у паузах.
        inputAudioNoiseReduction: { type: 'near_field' },
        turnDetection: {
            type: 'server_vad',
            prefix_padding_ms: cfg.vadPrefixPaddingMs,
            silence_duration_ms: cfg.vadSilenceMs,
        },
    })
}
