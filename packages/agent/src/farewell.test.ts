import { describe, expect, test } from 'bun:test'
import { looksLikeAbuse, looksLikeExplicitEndRequest, looksLikeFarewell } from './farewell.js'

describe('looksLikeFarewell', () => {
    test('detects direct farewell phrases in uk', () => {
        expect(looksLikeFarewell('Тоді до побачення!')).toBe(true)
        expect(looksLikeFarewell('На все добре.')).toBe(true)
        expect(looksLikeFarewell('Гарного дня вам.')).toBe(true)
    })

    test('detects agreement with closing signal in uk', () => {
        expect(looksLikeFarewell('Дякую, домовились, надішліть пропозицію.')).toBe(true)
        expect(looksLikeFarewell('Чекаю на документи, дякую.')).toBe(true)
    })

    test('detects an agent walking out over an insult in uk', () => {
        expect(looksLikeFarewell('Сергію, ви що собі дозволяєте? Я з вами розмову закінчила. До побачення.')).toBe(true)
    })

    test('detects an informal goodbye in uk', () => {
        expect(looksLikeFarewell('Все, з тобою каші не звариш. Піду до інших. Бувай.')).toBe(true)
        expect(looksLikeFarewell("Ну все, до зв'язку.")).toBe(true)
        expect(looksLikeFarewell('Прощавай.')).toBe(true)
    })

    test('ignores mid-call agreement without closing in uk', () => {
        expect(looksLikeFarewell('Домовились про зустріч у вівторок.')).toBe(false)
    })

    test('ignores unrelated text in uk', () => {
        expect(looksLikeFarewell('Це занадто дорого для нас.')).toBe(false)
    })

    describe('en locale', () => {
        test('detects positive farewell phrases', () => {
            expect(looksLikeFarewell('Well, goodbye then!', 'en')).toBe(true)
            expect(looksLikeFarewell('Have a good day!', 'en')).toBe(true)
            expect(looksLikeFarewell('Thank you, sounds good, send the details!', 'en')).toBe(true)
        })

        test('rejects negative/non-farewell phrases', () => {
            expect(looksLikeFarewell('This is too expensive for us.', 'en')).toBe(false)
            expect(looksLikeFarewell('Agreed on the price.', 'en')).toBe(false)
        })
    })

    describe('fr locale', () => {
        test('detects positive farewell phrases', () => {
            expect(looksLikeFarewell('Très bien, au revoir et bonne journée!', 'fr')).toBe(true)
            expect(looksLikeFarewell('À bientôt, merci.', 'fr')).toBe(true)
            expect(looksLikeFarewell("C'est d'accord, envoyez le devis, merci!", 'fr')).toBe(true)
        })

        test('rejects negative/non-farewell phrases', () => {
            expect(looksLikeFarewell('Nous devons réfléchir aux fonctionnalités.', 'fr')).toBe(false)
            expect(looksLikeFarewell("D'accord pour la démo demain.", 'fr')).toBe(false)
        })
    })

    describe('de locale', () => {
        test('detects positive farewell phrases', () => {
            expect(looksLikeFarewell('Vielen Dank und auf Wiederhören!', 'de')).toBe(true)
            expect(looksLikeFarewell('Schönen Tag noch!', 'de')).toBe(true)
            expect(looksLikeFarewell('Einverstanden, senden Sie das Angebot, danke.', 'de')).toBe(true)
        })

        test('rejects negative/non-farewell phrases', () => {
            expect(looksLikeFarewell('Das ist leider zu teuer für uns.', 'de')).toBe(false)
            expect(looksLikeFarewell('Einverstanden mit dem Termin.', 'de')).toBe(false)
        })
    })

    describe('it locale', () => {
        test('detects positive farewell phrases', () => {
            expect(looksLikeFarewell('Perfetto, arrivederci e buona giornata!', 'it')).toBe(true)
            expect(looksLikeFarewell('A presto, grazie.', 'it')).toBe(true)
            expect(looksLikeFarewell("D'accordo, invii la proposta, grazie!", 'it')).toBe(true)
        })

        test('rejects negative/non-farewell phrases', () => {
            expect(looksLikeFarewell('Questo costa troppo per il nostro budget.', 'it')).toBe(false)
            expect(looksLikeFarewell("D'accordo per martedì.", 'it')).toBe(false)
        })
    })

    describe('es locale', () => {
        test('detects positive farewell phrases', () => {
            expect(looksLikeFarewell('Muchas gracias y hasta luego!', 'es')).toBe(true)
            expect(looksLikeFarewell('Buen día, adiós.', 'es')).toBe(true)
            expect(looksLikeFarewell('De acuerdo, envíeme los detalles, gracias!', 'es')).toBe(true)
        })

        test('rejects negative/non-farewell phrases', () => {
            expect(looksLikeFarewell('Esto está fuera de nuestro presupuesto.', 'es')).toBe(false)
            expect(looksLikeFarewell('De acuerdo con la fecha.', 'es')).toBe(false)
        })
    })
})

describe('Gemini end signals', () => {
    test('recognizes an explicit request to end a Ukrainian call, including Russian STT', () => {
        expect(looksLikeExplicitEndRequest('Давай прощайся вже', 'uk')).toBe(true)
        expect(looksLikeExplicitEndRequest('Давай прощаться, закончим разговор', 'uk')).toBe(true)
        expect(looksLikeExplicitEndRequest('Давайте обговоримо ціну', 'uk')).toBe(false)
    })

    test('recognizes clear abuse without treating ordinary dissatisfaction as abuse', () => {
        expect(looksLikeAbuse('Ти тупой і нікому не потрібний')).toBe(true)
        expect(looksLikeAbuse('Мені не подобається така ціна')).toBe(false)
    })
})
