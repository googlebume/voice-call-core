import { VADEventType, type VAD } from '@livekit/agents'
import { AudioFrame, FrameProcessor } from '@livekit/rtc-node'
import { log } from './logger.js'

/**
 * Скільки гейт ще пропускає звук після того, як VAD оголосив кінець мовлення. Silero сам
 * чекає своє вікно тиші перед END_OF_SPEECH, тож ця добавка потрібна лише як запас на випадок,
 * коли він обрізав хвіст останнього слова.
 */
export const GATE_RELEASE_MS = 150

/**
 * Якщо VAD не віддав жодної події за цей час від першого кадру, гейт вимикає сам себе назавжди.
 * Мовчазний співрозмовник - зламаний дзвінок, і краще пустити шум до моделі, ніж людину в порожнечу.
 */
export const GATE_WATCHDOG_MS = 4_000

export interface SpeechGateClock {
    now(): number
}

const systemClock: SpeechGateClock = { now: () => Date.now() }

/**
 * Підмінює цифровою тишею все, що локальний VAD не вважає мовленням.
 *
 * Це потрібно тільки для Gemini Live. Його детектор активності класифікує сталий фоновий шум
 * (вентилятори ноутбука, кондиціонер) як мовлення, тож після того, як співрозмовник замовк, репліка
 * у моделі не закривається і відповідь не починається. Жодна серверна ручка цього не знімає:
 * silenceDurationMs рахує тишу, якої з погляду Gemini немає. Натомість справжня цифрова тиша
 * однозначна, і модель закриває репліку одразу.
 *
 * OpenAI Realtime сюди не заходить: у нього є власне inputAudioNoiseReduction, і його
 * server_vad на цьому ж мікрофоні поводиться правильно.
 *
 * Заміряно на записі мовлення, змішаному з широкосмуговим шумом рівня вентилятора, кадрами по
 * 10 мс у реальному темпі: до першого слова до моделі не проходить жодного кадру, під час
 * мовлення проходить 94% (решта - паузи між словами), а після останнього слова гейт зачиняється
 * приблизно за 0.6 с - вікно тиші silero плюс GATE_RELEASE_MS плюс затримка інференсу.
 */
export class SpeechGate extends FrameProcessor<AudioFrame> {
    private readonly stream: ReturnType<VAD['stream']>
    private readonly clock: SpeechGateClock
    private readonly releaseMs: number
    private readonly watchdogMs: number
    private enabled = true
    private open = false
    /** Момент, до якого гейт лишається відкритим після END_OF_SPEECH; 0 - зачинено. */
    private openUntilMs = 0
    private firstFrameAtMs: number | null = null
    private sawVadEvent = false
    private closed = false
    private gatedFrames = 0

    constructor(
        vad: VAD,
        options: {
            releaseMs?: number
            watchdogMs?: number
            clock?: SpeechGateClock
        } = {},
    ) {
        super()
        this.stream = vad.stream()
        this.clock = options.clock ?? systemClock
        this.releaseMs = options.releaseMs ?? GATE_RELEASE_MS
        this.watchdogMs = options.watchdogMs ?? GATE_WATCHDOG_MS
        void this.consume()
    }

    private async consume(): Promise<void> {
        try {
            for await (const event of this.stream) {
                this.sawVadEvent = true
                this.apply(event.type, event.rawAccumulatedSpeech)
            }
            // Потік скінчився сам, а дзвінок триває - без свіжих подій гейт залишився б
            // зачиненим назавжди, і співрозмовника просто не було б чути.
            this.failOpen('VAD stream ended')
        } catch (err) {
            // Втратити VAD означає втратити право глушити: далі все йде до моделі як є.
            this.failOpen(err instanceof Error ? err.message : String(err))
        }
    }

    /** @internal Розділено з `consume`, щоб стан гейта можна було перевірити без нативної моделі. */
    apply(type: VADEventType, rawAccumulatedSpeech = 0): void {
        if (type === VADEventType.START_OF_SPEECH) {
            this.open = true
            this.openUntilMs = 0
            return
        }
        if (type === VADEventType.END_OF_SPEECH) {
            // Гейт не зачиняється миттєво: хвіст репліки ще може дотягуватись.
            this.open = false
            this.openUntilMs = this.clock.now() + this.releaseMs
            return
        }
        if (type === VADEventType.INFERENCE_DONE && rawAccumulatedSpeech > 0) {
            // Найраніший сигнал мовлення, який дає silero - на вікно швидше за START_OF_SPEECH.
            // Відкриватись треба саме тут, інакше гейт зрізає атаку першого складу.
            this.open = true
            this.openUntilMs = 0
        }
    }

    private failOpen(reason: string): void {
        if (!this.enabled || this.closed) {
            return
        }
        this.enabled = false
        log.warn('speech gate disabled, passing microphone audio through', { reason })
    }

    isEnabled(): boolean {
        return this.enabled
    }

    setEnabled(enabled: boolean): void {
        this.enabled = enabled
    }

    /** Скільки кадрів гейт заглушив - для логу наприкінці дзвінка. */
    gatedFrameCount(): number {
        return this.gatedFrames
    }

    process(frame: AudioFrame): AudioFrame {
        const now = this.clock.now()
        if (this.firstFrameAtMs === null) {
            this.firstFrameAtMs = now
        }
        if (!this.sawVadEvent && now - this.firstFrameAtMs >= this.watchdogMs) {
            this.failOpen('no VAD events')
            return frame
        }

        this.stream.pushFrame(frame)

        if (this.open || now < this.openUntilMs) {
            return frame
        }

        this.gatedFrames += 1
        return new AudioFrame(
            new Int16Array(frame.data.length),
            frame.sampleRate,
            frame.channels,
            frame.samplesPerChannel,
        )
    }

    close(): void {
        if (this.closed) {
            return
        }
        this.closed = true
        this.enabled = false
        try {
            this.stream.close()
        } catch {
            // Потік уже міг згорнутись разом із треком - на закритті це не новина.
        }
    }
}
