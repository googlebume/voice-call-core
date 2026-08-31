import { llm } from '@livekit/agents'
import type { AgentHistoryTurn } from './session-config.js'

/**
 * Джоб, який піднявся після повернення менеджера, - новий процес: модель у ньому не пам'ятає
 * жодного слова з того, що вже прозвучало. Без засіяного контексту клієнт поводиться так, ніби
 * розмова щойно почалась, і перепитує те, на що йому вже відповіли.
 *
 * Ролі перевертаються навмисно: у транскрипті «client» - це агент, тобто його власні репліки
 * для моделі є assistant, а репліки менеджера - user.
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
            role: turn.speaker === 'manager' ? 'user' : 'assistant',
            content: turn.text,
        })
    }
    return context.items.length === 0 ? null : context
}
