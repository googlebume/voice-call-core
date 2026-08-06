import { llm } from '@livekit/agents'
import { z } from 'zod'
import type { WorkerConfig } from './config.js'
import { log, truncateText } from './logger.js'
import { lookupKnowledgeBase } from './session-config.js'

export interface KbToolOptions {
    config: WorkerConfig
    sessionId: string
    maxCalls: number
}

const LOOKUP_DOCS_DESCRIPTION =
    'Look up the sales documents you received before the call. Use only when the manager ' +
    'mentions a document, number or condition you do not already have in your materials. ' +
    'One short query about a single fact.'

function normalizeQuery(raw: string): string {
    return raw.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 200)
}

function formatLookupResult(result: Awaited<ReturnType<typeof lookupKnowledgeBase>>): string {
    if (result.status === 'ok') {
        return result.fragments.join('\n')
    }
    if (result.status === 'empty') {
        return 'У документах цього немає.'
    }
    return 'Зараз документи недоступні - скажи, що подивишся пізніше.'
}

export function createKbLookupTool(options: KbToolOptions): llm.FunctionTool<
    { query: string },
    unknown,
    string
> {
    const cache = new Map<string, string>()
    let callCount = 0

    return llm.tool({
        description: LOOKUP_DOCS_DESCRIPTION,
        parameters: z.object({
            query: z.string().describe('One short query about a single fact from the sales documents.'),
        }),
        execute: async ({ query }) => {
            const normalized = normalizeQuery(query)
            if (normalized === '') {
                return 'У документах цього немає.'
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
                return 'Більше документів під рукою немає - попроси менеджера надіслати.'
            }

            callCount += 1
            const startedAt = Date.now()
            const result = await lookupKnowledgeBase(options.config, options.sessionId, normalized, 4)
            const durationMs = Date.now() - startedAt
            const response = formatLookupResult(result)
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
