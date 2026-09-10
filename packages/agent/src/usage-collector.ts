import type { metrics } from '@livekit/agents'
import { log } from './logger.js'

/**
 * Шість непересічних лічильників realtime-розмови (README §3.2).
 * Сума будь-якої пари ніколи не описує ті самі токени двічі.
 */
export interface RealtimeUsage {
    input_text_tokens: number
    input_audio_tokens: number
    cached_input_text_tokens: number
    cached_input_audio_tokens: number
    output_text_tokens: number
    output_audio_tokens: number
}

/**
 * Збирає realtime-метрики LiveKit у шість лічильників.
 *
 * Фолбек без `cachedTokensDetails` при `cachedTokens > 0`: увесь кеш вважається
 * текстовим. Текстовий кеш дорожчий за аудіо в усіх провайдерів, тож помилка не
 * занижує рахунок (README §3.2).
 *
 * `inputTokens` (загальна сума) більше не надсилається. Якщо
 * `textTokens + audioTokens < inputTokens`, різниця губиться — лог `debug`.
 */
export class UsageCollector {
    private usage: RealtimeUsage = {
        input_text_tokens: 0,
        input_audio_tokens: 0,
        cached_input_text_tokens: 0,
        cached_input_audio_tokens: 0,
        output_text_tokens: 0,
        output_audio_tokens: 0,
    }
    private loggedCacheFallback = false
    private loggedInputSplitGap = false

    add(value: metrics.RealtimeModelMetrics): void {
        const inputDetails = value.inputTokenDetails
        const outputDetails = value.outputTokenDetails

        const textTokens = inputDetails?.textTokens ?? 0
        const audioTokens = inputDetails?.audioTokens ?? 0
        const cachedTokens = inputDetails?.cachedTokens ?? 0
        const cachedDetails = inputDetails?.cachedTokensDetails

        let cachedText: number
        let cachedAudio: number
        if (cachedDetails !== undefined) {
            cachedText = cachedDetails.textTokens ?? 0
            cachedAudio = cachedDetails.audioTokens ?? 0
        } else if (cachedTokens > 0) {
            cachedText = cachedTokens
            cachedAudio = 0
            if (!this.loggedCacheFallback) {
                this.loggedCacheFallback = true
                log.debug('cachedTokensDetails missing; treating cachedTokens as text cache', {
                    cached_tokens: cachedTokens,
                })
            }
        } else {
            cachedText = 0
            cachedAudio = 0
        }

        const inputTokens = value.inputTokens ?? 0
        if (!this.loggedInputSplitGap && textTokens + audioTokens < inputTokens) {
            this.loggedInputSplitGap = true
            log.debug('realtime input token split leaves a gap', {
                input_tokens: inputTokens,
                text_tokens: textTokens,
                audio_tokens: audioTokens,
                gap: inputTokens - textTokens - audioTokens,
            })
        }

        this.usage.cached_input_text_tokens += cachedText
        this.usage.cached_input_audio_tokens += cachedAudio
        this.usage.input_text_tokens += Math.max(textTokens - cachedText, 0)
        this.usage.input_audio_tokens += Math.max(audioTokens - cachedAudio, 0)
        this.usage.output_text_tokens += outputDetails?.textTokens ?? 0
        this.usage.output_audio_tokens += outputDetails?.audioTokens ?? 0
    }

    value(): RealtimeUsage | null {
        const usage = this.usage
        return Object.values(usage).some((count) => count > 0) ? { ...usage } : null
    }
}
