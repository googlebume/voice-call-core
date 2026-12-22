import type { VoiceSessionOutcome } from './contracts.js'
import { looksLikeAbuse, looksLikeExplicitEndRequest, looksLikeFarewell } from './farewell.js'
import { ASSISTANT_USER_END, resolvePrompt, type SessionProfile } from './prompts.js'
import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'

export type UserEndSignal = 'farewell' | 'explicit_end' | 'abuse'

export function detectUserEndSignal(text: string, locale: AgentLocale): UserEndSignal | null {
    if (looksLikeAbuse(text)) {
        return 'abuse'
    }
    if (looksLikeExplicitEndRequest(text, locale)) {
        return 'explicit_end'
    }
    if (looksLikeFarewell(text, locale)) {
        return 'farewell'
    }
    return null
}

const USER_END_INSTRUCTIONS: Record<AgentLocale, Record<UserEndSignal, string>> = {
    uk: {
        farewell:
            'Співрозмовник прощається. Скажи своє прощання однією-двома природними фразами в ролі, ' +
            'а потім у тому самому ході мовчки заверши дзвінок з результатом, який відповідає тому, ' +
            'чим насправді закінчилась розмова: «домовленість», якщо ви про щось домовились, інакше ' +
            '«відмова». Не став нових питань і не починай нову тему.',
        explicit_end:
            'Співрозмовник прямо попросив завершити дзвінок. Скажи своє прощання однією-двома ' +
            'природними фразами в ролі, а потім у тому самому ході мовчки заверши дзвінок з ' +
            'результатом, який відповідає тому, чим насправді закінчилась розмова: «домовленість», ' +
            'якщо ви про щось домовились, інакше «відмова». Не став нових питань і не починай нову тему.',
        abuse:
            'Співрозмовник перейшов на образи. Коротко й стримано, у ролі, дай зрозуміти, що на ' +
            'цьому розмова закінчена, і в тому самому ході мовчки заверши дзвінок з результатом ' +
            '«відмова». Не виправдовуйся, не сперечайся, не став питань.',
    },
    en: {
        farewell:
            'The other person is saying goodbye. Say your own goodbye in one or two natural, ' +
            'in-character sentences, then in that same turn silently end the call with the outcome ' +
            'that matches how the conversation actually ended: "agreement" if you agreed on something, ' +
            'otherwise "refusal". Do not ask new questions or open a new topic.',
        explicit_end:
            'The other person directly asked to end the call. Say your own goodbye in one or two ' +
            'natural, in-character sentences, then in that same turn silently end the call with the ' +
            'outcome that matches how the conversation actually ended: "agreement" if you agreed on ' +
            'something, otherwise "refusal". Do not ask new questions or open a new topic.',
        abuse:
            'The other person turned abusive. Briefly and calmly, in character, make it clear the ' +
            'conversation is over, and in that same turn silently end the call with the outcome ' +
            '"refusal". Do not justify yourself, do not argue, do not ask questions.',
    },
    de: {
        farewell:
            'Der Gesprächspartner verabschiedet sich. Verabschiede dich selbst mit ein bis zwei ' +
            'natürlichen, rollengerechten Sätzen und beende im selben Zug still das Gespräch mit dem ' +
            'Ergebnis, das dem tatsächlichen Ausgang entspricht: „Einigung“, wenn ihr euch geeinigt ' +
            'habt, sonst „Ablehnung“. Stelle keine neuen Fragen und beginne kein neues Thema.',
        explicit_end:
            'Der Gesprächspartner hat direkt gebeten, das Gespräch zu beenden. Verabschiede dich ' +
            'selbst mit ein bis zwei natürlichen, rollengerechten Sätzen und beende im selben Zug ' +
            'still das Gespräch mit dem Ergebnis, das dem tatsächlichen Ausgang entspricht: ' +
            '„Einigung“, wenn ihr euch geeinigt habt, sonst „Ablehnung“. Stelle keine neuen Fragen ' +
            'und beginne kein neues Thema.',
        abuse:
            'Der Gesprächspartner wurde beleidigend. Mach kurz und gefasst, in deiner Rolle, deutlich, ' +
            'dass das Gespräch beendet ist, und beende im selben Zug still das Gespräch mit dem ' +
            'Ergebnis „Ablehnung“. Rechtfertige dich nicht, streite nicht, stelle keine Fragen.',
    },
    es: {
        farewell:
            'El interlocutor se está despidiendo. Despídete tú también en una o dos frases naturales, ' +
            'dentro de tu papel, y en ese mismo turno termina la llamada en silencio con el resultado ' +
            'que corresponda a cómo terminó realmente la conversación: «acuerdo» si llegaron a un ' +
            'acuerdo, si no, «rechazo». No hagas preguntas nuevas ni abras un tema nuevo.',
        explicit_end:
            'El interlocutor pidió directamente terminar la llamada. Despídete tú también en una o dos ' +
            'frases naturales, dentro de tu papel, y en ese mismo turno termina la llamada en silencio ' +
            'con el resultado que corresponda a cómo terminó realmente la conversación: «acuerdo» si ' +
            'llegaron a un acuerdo, si no, «rechazo». No hagas preguntas nuevas ni abras un tema nuevo.',
        abuse:
            'El interlocutor se puso ofensivo. Breve y con calma, dentro de tu papel, deja claro que la ' +
            'conversación terminó, y en ese mismo turno termina la llamada en silencio con el resultado ' +
            '«rechazo». No te justifiques, no discutas, no hagas preguntas.',
    },
    fr: {
        farewell:
            'L interlocuteur dit au revoir. Dis toi aussi au revoir en une ou deux phrases naturelles, ' +
            'dans ton rôle, puis, dans ce même tour, termine l appel en silence avec le résultat ' +
            'correspondant à la façon dont la conversation s est réellement terminée : « accord » si ' +
            'vous vous êtes mis d accord, sinon « refus ». Ne pose pas de nouvelles questions et n ' +
            'ouvre pas de nouveau sujet.',
        explicit_end:
            'L interlocuteur a demandé directement de terminer l appel. Dis toi aussi au revoir en une ' +
            'ou deux phrases naturelles, dans ton rôle, puis, dans ce même tour, termine l appel en ' +
            'silence avec le résultat correspondant à la façon dont la conversation s est réellement ' +
            'terminée : « accord » si vous vous êtes mis d accord, sinon « refus ». Ne pose pas de ' +
            'nouvelles questions et n ouvre pas de nouveau sujet.',
        abuse:
            'L interlocuteur est devenu insultant. Brièvement et calmement, dans ton rôle, fais ' +
            'comprendre que la conversation est terminée, puis, dans ce même tour, termine l appel en ' +
            'silence avec le résultat « refus ». Ne te justifie pas, ne discute pas, ne pose pas de questions.',
    },
    it: {
        farewell:
            'L interlocutore sta salutando. Saluta anche tu con una o due frasi naturali, nel tuo ' +
            'ruolo, poi, nello stesso turno, chiudi la chiamata in silenzio con il risultato che ' +
            'corrisponde a come è davvero finita la conversazione: «accordo» se avete trovato un ' +
            'accordo, altrimenti «rifiuto». Non fare nuove domande e non aprire un nuovo argomento.',
        explicit_end:
            'L interlocutore ha chiesto direttamente di terminare la chiamata. Saluta anche tu con una ' +
            'o due frasi naturali, nel tuo ruolo, poi, nello stesso turno, chiudi la chiamata in ' +
            'silenzio con il risultato che corrisponde a come è davvero finita la conversazione: ' +
            '«accordo» se avete trovato un accordo, altrimenti «rifiuto». Non fare nuove domande e non ' +
            'aprire un nuovo argomento.',
        abuse:
            'L interlocutore è diventato offensivo. In modo breve e pacato, nel tuo ruolo, fai capire ' +
            'che la conversazione è finita, poi, nello stesso turno, chiudi la chiamata in silenzio con ' +
            'il risultato «rifiuto». Non giustificarti, non discutere, non fare domande.',
    },
}

export function userEndInstruction(
    signal: UserEndSignal,
    locale: AgentLocale,
    profile: SessionProfile = 'counterpart',
): string {
    const byLocale = USER_END_INSTRUCTIONS[locale] ?? USER_END_INSTRUCTIONS[AGENT_LOCALE_DEFAULT]
    const text = profile === 'counterpart' ? byLocale[signal] : ASSISTANT_USER_END[signal]
    return resolvePrompt('userEnd', text, { profile, locale, trigger: signal })
}

export function fallbackOutcome(signal: UserEndSignal): VoiceSessionOutcome {
    return signal === 'abuse' ? 'refusal' : ''
}
