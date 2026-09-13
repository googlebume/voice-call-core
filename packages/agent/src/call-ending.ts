import type { VoiceSessionOutcome } from './contracts.js'
import { looksLikeAbuse, looksLikeExplicitEndRequest, looksLikeFarewell } from './farewell.js'
import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'

export type ManagerEndSignal = 'farewell' | 'explicit_end' | 'abuse'

export function detectManagerEndSignal(text: string, locale: AgentLocale): ManagerEndSignal | null {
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

const MANAGER_END_INSTRUCTIONS: Record<AgentLocale, Record<ManagerEndSignal, string>> = {
    uk: {
        farewell:
            'Співрозмовник прощається. Скажи своє прощання однією-двома природними фразами в ролі, ' +
            'а потім у тому самому ході виклич end_call з результатом, який відповідає тому, чим ' +
            'насправді закінчилась розмова: deal, якщо ви про щось домовились, інакше refusal. ' +
            'Не став нових питань і не починай нову тему.',
        explicit_end:
            'Співрозмовник прямо попросив завершити дзвінок. Скажи своє прощання однією-двома ' +
            'природними фразами в ролі, а потім у тому самому ході виклич end_call з результатом, ' +
            'який відповідає тому, чим насправді закінчилась розмова: deal, якщо ви про щось ' +
            'домовились, інакше refusal. Не став нових питань і не починай нову тему.',
        abuse:
            'Співрозмовник перейшов на образи. Коротко й стримано, у ролі, дай зрозуміти, що на ' +
            'цьому розмова закінчена, і в тому самому ході виклич end_call з результатом refusal. ' +
            'Не виправдовуйся, не сперечайся, не став питань.',
    },
    en: {
        farewell:
            'The other person is saying goodbye. Say your own goodbye in one or two natural, ' +
            'in-character sentences, then in that same turn call end_call with the outcome that ' +
            'matches how the conversation actually ended: deal if you agreed on something, ' +
            'otherwise refusal. Do not ask new questions or open a new topic.',
        explicit_end:
            'The other person directly asked to end the call. Say your own goodbye in one or two ' +
            'natural, in-character sentences, then in that same turn call end_call with the outcome ' +
            'that matches how the conversation actually ended: deal if you agreed on something, ' +
            'otherwise refusal. Do not ask new questions or open a new topic.',
        abuse:
            'The other person turned abusive. Briefly and calmly, in character, make it clear the ' +
            'conversation is over, and in that same turn call end_call with the outcome refusal. ' +
            'Do not justify yourself, do not argue, do not ask questions.',
    },
    de: {
        farewell:
            'Der Gesprächspartner verabschiedet sich. Verabschiede dich selbst mit ein bis zwei ' +
            'natürlichen, rollengerechten Sätzen und rufe im selben Zug end_call mit dem Ergebnis auf, ' +
            'das dem tatsächlichen Ausgang des Gesprächs entspricht: deal, wenn ihr euch geeinigt habt, ' +
            'sonst refusal. Stelle keine neuen Fragen und beginne kein neues Thema.',
        explicit_end:
            'Der Gesprächspartner hat direkt gebeten, das Gespräch zu beenden. Verabschiede dich ' +
            'selbst mit ein bis zwei natürlichen, rollengerechten Sätzen und rufe im selben Zug ' +
            'end_call mit dem Ergebnis auf, das dem tatsächlichen Ausgang des Gesprächs entspricht: ' +
            'deal, wenn ihr euch geeinigt habt, sonst refusal. Stelle keine neuen Fragen und beginne ' +
            'kein neues Thema.',
        abuse:
            'Der Gesprächspartner wurde beleidigend. Mach kurz und gefasst, in deiner Rolle, deutlich, ' +
            'dass das Gespräch beendet ist, und rufe im selben Zug end_call mit dem Ergebnis refusal ' +
            'auf. Rechtfertige dich nicht, streite nicht, stelle keine Fragen.',
    },
    es: {
        farewell:
            'El interlocutor se está despidiendo. Despídete tú también en una o dos frases naturales, ' +
            'dentro de tu papel, y en ese mismo turno llama a end_call con el resultado que corresponda ' +
            'a cómo terminó realmente la conversación: deal si llegaron a un acuerdo, si no, refusal. ' +
            'No hagas preguntas nuevas ni abras un tema nuevo.',
        explicit_end:
            'El interlocutor pidió directamente terminar la llamada. Despídete tú también en una o dos ' +
            'frases naturales, dentro de tu papel, y en ese mismo turno llama a end_call con el ' +
            'resultado que corresponda a cómo terminó realmente la conversación: deal si llegaron a un ' +
            'acuerdo, si no, refusal. No hagas preguntas nuevas ni abras un tema nuevo.',
        abuse:
            'El interlocutor se puso ofensivo. Breve y con calma, dentro de tu papel, deja claro que la ' +
            'conversación terminó, y en ese mismo turno llama a end_call con el resultado refusal. No te ' +
            'justifiques, no discutas, no hagas preguntas.',
    },
    fr: {
        farewell:
            'L interlocuteur dit au revoir. Dis toi aussi au revoir en une ou deux phrases naturelles, ' +
            'dans ton rôle, puis, dans ce même tour, appelle end_call avec le résultat correspondant à ' +
            'la façon dont la conversation s est réellement terminée : deal si vous vous êtes mis d ' +
            'accord, sinon refusal. Ne pose pas de nouvelles questions et n ouvre pas de nouveau sujet.',
        explicit_end:
            'L interlocuteur a demandé directement de terminer l appel. Dis toi aussi au revoir en une ' +
            'ou deux phrases naturelles, dans ton rôle, puis, dans ce même tour, appelle end_call avec ' +
            'le résultat correspondant à la façon dont la conversation s est réellement terminée : deal ' +
            'si vous vous êtes mis d accord, sinon refusal. Ne pose pas de nouvelles questions et n ' +
            'ouvre pas de nouveau sujet.',
        abuse:
            'L interlocuteur est devenu insultant. Brièvement et calmement, dans ton rôle, fais ' +
            'comprendre que la conversation est terminée, puis, dans ce même tour, appelle end_call ' +
            'avec le résultat refusal. Ne te justifie pas, ne discute pas, ne pose pas de questions.',
    },
    it: {
        farewell:
            'L interlocutore sta salutando. Saluta anche tu con una o due frasi naturali, nel tuo ' +
            'ruolo, poi, nello stesso turno, chiama end_call con il risultato che corrisponde a come è ' +
            'davvero finita la conversazione: deal se avete trovato un accordo, altrimenti refusal. Non ' +
            'fare nuove domande e non aprire un nuovo argomento.',
        explicit_end:
            'L interlocutore ha chiesto direttamente di terminare la chiamata. Saluta anche tu con una ' +
            'o due frasi naturali, nel tuo ruolo, poi, nello stesso turno, chiama end_call con il ' +
            'risultato che corrisponde a come è davvero finita la conversazione: deal se avete trovato ' +
            'un accordo, altrimenti refusal. Non fare nuove domande e non aprire un nuovo argomento.',
        abuse:
            'L interlocutore è diventato offensivo. In modo breve e pacato, nel tuo ruolo, fai capire ' +
            'che la conversazione è finita, poi, nello stesso turno, chiama end_call con il risultato ' +
            'refusal. Non giustificarti, non discutere, non fare domande.',
    },
}

export function managerEndInstruction(signal: ManagerEndSignal, locale: AgentLocale): string {
    const byLocale = MANAGER_END_INSTRUCTIONS[locale] ?? MANAGER_END_INSTRUCTIONS[AGENT_LOCALE_DEFAULT]
    return byLocale[signal]
}

export function fallbackOutcome(signal: ManagerEndSignal): VoiceSessionOutcome {
    return signal === 'abuse' ? 'refusal' : ''
}
