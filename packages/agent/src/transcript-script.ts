import type { AgentLocale } from './locale.js'

// gemini-3.8-live takes no language code, so its input transcription guesses the language per
// utterance. Short Ukrainian interjections come back romanized ("Ага, так" -> "Aha, tak."), and
// that text lands in the session history and in front of the evaluator. The model itself hears
// the words correctly - only the transcript is wrong, so only the transcript is restored.

const CYRILLIC = /[\u0400-\u04FF]/
const LATIN = /[A-Za-z]/
// Ukrainian romanization never produces w, q, x or these English spellings: a short phrase
// carrying them is English the manager actually said, not a romanized Ukrainian one.
const ENGLISH_HINT = /[wqx]|th|ee|oo|ou/i
// Short English replies that contain none of the letters above.
const ENGLISH_WORDS = new Set(['yes', 'yeah', 'yep', 'ok', 'okay', 'hello', 'hi', 'sorry', 'sure', 'right', 'cool', 'nice', 'deal', 'great', 'fine', 'perfect', 'please', 'bye'])
const MAX_WORDS = 6

// Longest spellings first: the national romanization (KMU 2010) plus the common variants the
// recognizer produces for the same sounds.
const DIGRAPHS: readonly (readonly [string, string])[] = [
    ['shch', 'щ'],
    ['zgh', 'зг'],
    ['zh', 'ж'],
    ['kh', 'х'],
    ['ts', 'ц'],
    ['ch', 'ч'],
    ['sh', 'ш'],
    ['yu', 'ю'],
    ['iu', 'ю'],
    ['ya', 'я'],
    ['ia', 'я'],
    ['ye', 'є'],
    ['ie', 'є'],
]

// "yi" is ї only at the start of a word; inside one the romanization spells ї as a plain "i",
// which after a vowel is ї (Київ, мої, її) - і almost never follows a vowel in Ukrainian.
const VOWELS = 'aeiouy'
const WORD_INITIAL: readonly (readonly [string, string])[] = [['yi', 'ї']]

const LETTERS: Readonly<Record<string, string>> = {
    a: 'а', b: 'б', c: 'ц', d: 'д', e: 'е', f: 'ф', g: 'ґ', h: 'г', i: 'і', j: 'й', k: 'к',
    l: 'л', m: 'м', n: 'н', o: 'о', p: 'п', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', y: 'и',
    z: 'з',
}

function transliterateWord(word: string): string {
    let out = ''
    let index = 0
    while (index < word.length) {
        const rest = word.slice(index).toLowerCase()
        const digraph =
            (index === 0 ? WORD_INITIAL.find(([latin]) => rest.startsWith(latin)) : undefined) ??
            DIGRAPHS.find(([latin]) => rest.startsWith(latin))
        const afterVowel = index > 0 && VOWELS.includes(word[index - 1]!.toLowerCase())
        const [latin, cyrillic] =
            digraph ??
            (rest[0] === 'i' && afterVowel ? ['i', 'ї'] : [rest[0]!, LETTERS[rest[0]!] ?? word[index]!])
        const source = word.slice(index, index + latin.length)
        out += source[0] !== source[0]!.toLowerCase() ? cyrillic.toUpperCase() : cyrillic
        index += latin.length
    }
    return out
}

function isAcronym(word: string): boolean {
    return word.length > 1 && word === word.toUpperCase()
}

/**
 * Turns a romanized Ukrainian manager transcript back into Cyrillic. Anything that does not look
 * like a short romanized phrase - Cyrillic text, longer speech, English words, acronyms - is
 * returned untouched.
 */
export function restoreManagerScript(text: string, locale: AgentLocale): string {
    if (locale !== 'uk' || CYRILLIC.test(text) || !LATIN.test(text) || ENGLISH_HINT.test(text)) {
        return text
    }
    const words = text.match(/[A-Za-z']+/g) ?? []
    if (
        words.length > MAX_WORDS ||
        words.some((word) => isAcronym(word) || ENGLISH_WORDS.has(word.toLowerCase()))
    ) {
        return text
    }
    return text.replace(/[A-Za-z]+/g, transliterateWord).replace(/(?<=[\u0400-\u04FF])'(?=[\u0400-\u04FF])/g, 'ʼ')
}
