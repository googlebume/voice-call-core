import { llm } from '@livekit/agents'
import type { AgentHistoryTurn } from './session-config.js'

/**
 * Джоб, який піднявся після повернення співрозмовника, - новий процес: модель у ньому не пам'ятає
 * жодного слова з того, що вже прозвучало. Без засіяного контексту агент поводиться так, ніби
 * розмова щойно почалась, і перепитує те, на що йому вже відповіли.
 *
 * Ролі перевертаються навмисно: у транскрипті «agent» - це агент, тобто його власні репліки
 * для моделі є assistant, а репліки співрозмовника - user.
 */
export function buildResumeChatContext(
    history: readonly AgentHistoryTurn[],
): llm.ChatContext | null {
    if (history.length === 0) {
        return null
    }
    const context = llm.ChatContext.empty()
    for (const turn of history) {
        if (turn.text.trim() === '') {
            continue
        }
        context.addMessage({
            role: turn.speaker === 'user' ? 'user' : 'assistant',
            content: turn.text,
        })
    }
    return context.items.length === 0 ? null : context
}
