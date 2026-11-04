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
    private sessionMs = 0
    private loggedCacheFallback = false
    private loggedInputSplitGap = false

    add(value: metrics.RealtimeModelMetrics): void {
        // Only a per-second voice model (GPT-Live) reports session duration; its tokens are zero.
        const sessionMs = value.sessionDurationMs ?? 0
        if (Number.isFinite(sessionMs) && sessionMs > 0) {
            this.sessionMs += sessionMs
        }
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
        // Gemini тарифікує thinking як вихідний текст, але не включає його в розбивку
        // за модальностями - лише в reasoningTokens. OpenAI це поле не заповнює.
        this.usage.output_text_tokens += (outputDetails?.textTokens ?? 0) + (value.reasoningTokens ?? 0)
        this.usage.output_audio_tokens += outputDetails?.audioTokens ?? 0
    }

    value(): RealtimeUsage | null {
        const usage = this.usage
        return Object.values(usage).some((count) => count > 0) ? { ...usage } : null
    }

    /** Session seconds of a per-second voice model, rounded to milliseconds; 0 for token models. */
    billedSeconds(): number {
        return Math.round(this.sessionMs) / 1000
    }
}

export interface BackendUsage extends RealtimeUsage {
    model: string
}

/**
 * Токени фонової Responses-моделі GPT-Live: вона виконує інструменти й міркування, і
 * тарифікується окремо від голосу. `completionTokens` уже містить reasoning-токени, а
 * `promptTokens` - кешовані.
 */
export class BackendUsageCollector {
    private readonly usage = new Map<string, BackendUsage>()

    add(value: metrics.LLMMetrics): void {
        const model = value.metadata?.modelName ?? ''
        if (model === '') {
            return
        }
        const cached = Math.max(value.promptCachedTokens, 0)
        const current = this.usage.get(model) ?? {
            model,
            input_text_tokens: 0,
            input_audio_tokens: 0,
            cached_input_text_tokens: 0,
            cached_input_audio_tokens: 0,
            output_text_tokens: 0,
            output_audio_tokens: 0,
        }
        current.cached_input_text_tokens += cached
        current.input_text_tokens += Math.max(value.promptTokens - cached, 0)
        current.output_text_tokens += Math.max(value.completionTokens, 0)
        this.usage.set(model, current)
    }

    values(): BackendUsage[] {
        return [...this.usage.values()]
            .filter((usage) => usage.input_text_tokens + usage.cached_input_text_tokens + usage.output_text_tokens > 0)
            .map((usage) => ({ ...usage }))
    }
}
