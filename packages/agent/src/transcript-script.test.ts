import { describe, expect, test } from 'bun:test'
import { restoreManagerScript } from './manager-script.js'

describe('restoreManagerScript', () => {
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
        expect(restoreManagerScript(input, 'uk')).toBe(expected)
    })

    test('keeps a Cyrillic transcript as is', () => {
        expect(restoreManagerScript('Ага, так.', 'uk')).toBe('Ага, так.')
    })

    test('keeps mixed text with Cyrillic as is', () => {
        expect(restoreManagerScript('Наша CRM готова', 'uk')).toBe('Наша CRM готова')
    })

    test('keeps English with letters romanization never uses', () => {
        expect(restoreManagerScript('Okay, wait', 'uk')).toBe('Okay, wait')
        expect(restoreManagerScript('Thanks', 'uk')).toBe('Thanks')
        expect(restoreManagerScript('Yes, okay', 'uk')).toBe('Yes, okay')
        expect(restoreManagerScript('Sorry', 'uk')).toBe('Sorry')
    })

    test('keeps acronyms', () => {
        expect(restoreManagerScript('CRM', 'uk')).toBe('CRM')
    })

    test('keeps longer speech untouched', () => {
        const text = 'Ya rozumiiu vas ale tse duzhe vazhlyvo dlia nas zaraz'
        expect(restoreManagerScript(text, 'uk')).toBe(text)
    })

    test('does nothing outside the Ukrainian locale', () => {
        expect(restoreManagerScript('Aha, tak.', 'en')).toBe('Aha, tak.')
        expect(restoreManagerScript('Ja, genau', 'de')).toBe('Ja, genau')
    })

    test('keeps blank text', () => {
        expect(restoreManagerScript('', 'uk')).toBe('')
        expect(restoreManagerScript('  ', 'uk')).toBe('  ')
    })
})
