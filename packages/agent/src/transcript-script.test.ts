import { describe, expect, test } from 'bun:test'
import { restoreUserScript } from './transcript-script.js'

describe('restoreUserScript', () => {
    test.each([
        ['Aha, tak.', 'Ага, так.'],
        ['aha', 'ага'],
        ['Dobre.', 'Добре.'],
        ['Ni, diakuiu.', 'Ні, дякую.'],
        ['Dyakuyu, do pobachennia', 'Дякую, до побачення'],
        ['Ne tsikavo', 'Не цікаво'],
        ['Shcho?', 'Що?'],
        ['Zhodnykh problem', 'Жодних проблем'],
        ['Yizhte', 'Їжте'],
        ['Kyiv', 'Київ'],
        ['Moi', 'Мої'],
        ["Pam'iataiu", 'Памʼятаю'],
    ])('romanized %p becomes %p', (input, expected) => {
        expect(restoreUserScript(input, 'uk')).toBe(expected)
    })

    test('keeps a Cyrillic transcript as is', () => {
        expect(restoreUserScript('Ага, так.', 'uk')).toBe('Ага, так.')
    })

    test('keeps mixed text with Cyrillic as is', () => {
        expect(restoreUserScript('Наша CRM готова', 'uk')).toBe('Наша CRM готова')
    })

    test('keeps English with letters romanization never uses', () => {
        expect(restoreUserScript('Okay, wait', 'uk')).toBe('Okay, wait')
        expect(restoreUserScript('Thanks', 'uk')).toBe('Thanks')
        expect(restoreUserScript('Yes, okay', 'uk')).toBe('Yes, okay')
        expect(restoreUserScript('Sorry', 'uk')).toBe('Sorry')
    })

    test('keeps acronyms', () => {
        expect(restoreUserScript('CRM', 'uk')).toBe('CRM')
    })

    test('keeps longer speech untouched', () => {
        const text = 'Ya rozumiiu vas ale tse duzhe vazhlyvo dlia nas zaraz'
        expect(restoreUserScript(text, 'uk')).toBe(text)
    })

    test('does nothing outside the Ukrainian locale', () => {
        expect(restoreUserScript('Aha, tak.', 'en')).toBe('Aha, tak.')
        expect(restoreUserScript('Ja, genau', 'de')).toBe('Ja, genau')
    })

    test('keeps blank text', () => {
        expect(restoreUserScript('', 'uk')).toBe('')
        expect(restoreUserScript('  ', 'uk')).toBe('  ')
    })
})
