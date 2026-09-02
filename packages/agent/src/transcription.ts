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
    uk: 'Телефонна розмова менеджера з продажу та клієнта українською мовою. Записуй дослівно українською кирилицею.',
    en: 'A sales call between a sales manager and a client in English. Transcribe verbatim in English using the Latin alphabet.',
    fr: 'Un appel commercial entre un commercial et un client en français. Transcris mot à mot en français avec l’alphabet latin.',
    de: 'Ein Verkaufsgespräch zwischen einem Vertriebsmitarbeiter und einem Kunden auf Deutsch. Transkribiere wörtlich auf Deutsch in lateinischer Schrift.',
    it: 'Una telefonata di vendita tra un venditore e un cliente in italiano. Trascrivi alla lettera in italiano con l’alfabeto latino.',
    es: 'Una llamada de ventas entre un comercial y un cliente en español. Transcribe literalmente en español con el alfabeto latino.',
}

export function transcriptionLanguage(locale: AgentLocale): string {
    return TRANSCRIPTION_LANGUAGE[locale]
}

export function buildInputAudioTranscription(
    locale: AgentLocale,
    model: string,
): InputAudioTranscription {
    return {
        model,
        language: TRANSCRIPTION_LANGUAGE[locale],
        prompt: TRANSCRIPTION_PROMPT[locale],
    }
}
