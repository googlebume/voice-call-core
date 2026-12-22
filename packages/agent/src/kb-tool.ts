import { llm } from '@livekit/agents'
import { z } from 'zod'
import type { WorkerConfig } from './config.js'
import { resolvePrompt, type SessionProfile } from './prompts.js'
import { AGENT_LOCALE_DEFAULT, type AgentLocale } from './locale.js'
import { log, truncateText } from './logger.js'
import { lookupKnowledgeBase } from './session-config.js'

export interface KbToolOptions {
    config: WorkerConfig
    sessionId: string
    maxCalls: number
    locale?: AgentLocale
    profile?: SessionProfile
}

const LOOKUP_DOCS_DESCRIPTION =
    'Look up the documents you received before the call. Use only when the other person ' +
    'mentions a document, number or condition you do not already have in your materials. ' +
    'One short query about a single fact.'

export interface KbMessages {
    empty: string
    unavailable: string
    limitReached: string
}

export const KB_MESSAGES: Record<AgentLocale, KbMessages> = {
    uk: {
        empty: 'У документах цього немає.',
        unavailable: 'Зараз документи недоступні - скажи, що подивишся пізніше.',
        limitReached: 'Більше документів під рукою немає - попроси співрозмовника надіслати.',
    },
    en: {
        empty: 'This is not in the documents.',
        unavailable: 'The documents are currently unavailable - say that you will check later.',
        limitReached: 'No more documents at hand - ask the other person to send them.',
    },
    fr: {
        empty: 'Ce n’est pas dans les documents.',
        unavailable: 'Les documents sont actuellement indisponibles - dis que tu regarderas plus tard.',
        limitReached: 'Plus aucun document sous la main - demande à l’interlocuteur de les envoyer.',
    },
    de: {
        empty: 'Das steht nicht in den Dokumenten.',
        unavailable: 'Die Dokumente sind derzeit nicht verfügbar - sag, dass du später nachschauen wirst.',
        limitReached: 'Keine weiteren Dokumente zur Hand - bitte den Gesprächspartner, sie zuzusenden.',
    },
    it: {
        empty: 'Questo non è presente nei documenti.',
        unavailable: 'I documenti non sono attualmente disponibili - di’ che controllerai più tardi.',
        limitReached: 'Non ci sono altri documenti a portata di mano - chiedi all’interlocutore di inviarli.',
    },
    es: {
        empty: 'Esto no está en los documentos.',
        unavailable: 'Los documentos no están disponibles en este momento - di que lo revisarás más tarde.',
        limitReached: 'No hay más documentos a mano - pide al interlocutor que los envíe.',
    },
}

function normalizeQuery(raw: string): string {
    return raw.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 200)
}

export function formatLookupResult(
    result: Awaited<ReturnType<typeof lookupKnowledgeBase>>,
    locale: AgentLocale = AGENT_LOCALE_DEFAULT,
): string {
    const messages = KB_MESSAGES[locale] ?? KB_MESSAGES[AGENT_LOCALE_DEFAULT]
    if (result.status === 'ok') {
        return result.fragments.join('\n')
    }
    if (result.status === 'empty') {
        return messages.empty
    }
    return messages.unavailable
}

export function createKbLookupTool(options: KbToolOptions): llm.AnonFunctionTool<
    { query: string },
    unknown,
    string
> {
    const locale = options.locale ?? AGENT_LOCALE_DEFAULT
    const messages = KB_MESSAGES[locale] ?? KB_MESSAGES[AGENT_LOCALE_DEFAULT]
    const cache = new Map<string, string>()
    let callCount = 0

    return llm.tool({
        description: resolvePrompt('lookupTool', LOOKUP_DOCS_DESCRIPTION, {
            profile: options.profile ?? 'assistant',
            locale,
        }),
        parameters: z.object({
            query: z.string().describe('One short query about a single fact from the documents.'),
        }),
        execute: async ({ query }) => {
            const normalized = normalizeQuery(query)
            if (normalized === '') {
                return messages.empty
            }

            const cached = cache.get(normalized)
            if (cached !== undefined) {
                return cached
            }

            if (callCount >= options.maxCalls) {
                log.warn('kb lookup limit reached', {
                    session_id: options.sessionId,
                    max_calls: options.maxCalls,
                })
                return messages.limitReached
            }

            callCount += 1
            const startedAt = Date.now()
            const result = await lookupKnowledgeBase(options.config, options.sessionId, normalized, 4)
            const durationMs = Date.now() - startedAt
            const response = formatLookupResult(result, locale)
            cache.set(normalized, response)

            log.info('kb lookup executed', {
                session_id: options.sessionId,
                query_preview: truncateText(normalized),
                status: result.status,
                duration_ms: durationMs,
                call_index: callCount,
            })

            return response
        },
    })
}
