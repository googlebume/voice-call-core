import { resolvePrompt, type SessionProfile } from './prompts.js'
import type { AgentLocale } from './locale.js'

/**
 * Опції транскрипції вхідного аудіо для Realtime API. Структурно сумісні з
 * `api_proto.InputAudioTranscription` плагіна, але оголошені локально: плагін не
 * реекспортує цей тип із публічного входу.
 */
export interface InputAudioTranscription {
    model: string
    language: string
    prompt: string
}

/**
 * ISO-639-1 для STT. Без цього поля Realtime визначає мову заново на кожній репліці,
 * і на коротких чи шумних фрагментах зривається на мову поза локалізацією проєкту -
 * транскрипт приходить ієрогліфами. Коди навмисно виписані явно, а не взяті зі слуга
 * локалі: слуг - наш ідентифікатор, і колись може розійтися з ISO (напр. `pt-BR`).
 */
const TRANSCRIPTION_LANGUAGE: Record<AgentLocale, string> = {
    uk: 'uk',
    en: 'en',
    fr: 'fr',
    de: 'de',
    it: 'it',
    es: 'es',
}

/**
 * Підказка для STT: контекст розмови плюс вимога писати рідним письмом. `language`
 * прибиває мову, а prompt додатково утримує модель від транслітерації та від
 * "домальовування" слів у тиші.
 */
const TRANSCRIPTION_PROMPT: Record<AgentLocale, string> = {
    uk: 'Телефонна розмова двох людей українською мовою. Записуй дослівно українською кирилицею.',
    en: 'A phone conversation between two people in English. Transcribe verbatim in English using the Latin alphabet.',
    fr: 'Une conversation téléphonique entre deux personnes en français. Transcris mot à mot en français avec l’alphabet latin.',
    de: 'Ein Telefongespräch zwischen zwei Personen auf Deutsch. Transkribiere wörtlich auf Deutsch in lateinischer Schrift.',
    it: 'Una conversazione telefonica tra due persone in italiano. Trascrivi alla lettera in italiano con l’alfabeto latino.',
    es: 'Una conversación telefónica entre dos personas en español. Transcribe literalmente en español con el alfabeto latino.',
}

export function transcriptionLanguage(locale: AgentLocale): string {
    return TRANSCRIPTION_LANGUAGE[locale]
}

export function buildInputAudioTranscription(
    locale: AgentLocale,
    model: string,
    profile: SessionProfile = 'assistant',
): InputAudioTranscription {
    return {
        model,
        language: TRANSCRIPTION_LANGUAGE[locale],
        prompt: resolvePrompt('transcription', TRANSCRIPTION_PROMPT[locale], { profile, locale }),
    }
}
