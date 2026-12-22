import { voice, type JobContext } from '@livekit/agents'
import { reportSessionStarted } from './call-runtime.js'
import type { WorkerConfig } from './config.js'
import { runLineCheck } from './line-check.js'
import { log } from './logger.js'
import { lineCheckInstruction, lineCheckSentence } from './phone.js'
import { createPhoneLineHangup } from './phone-runtime.js'
import { USER_RELOAD_INPUT_OPTIONS } from './presence.js'
import { Publisher } from './publisher.js'
import { createRealtimeSession } from './realtime-model.js'
import { reportEvent, type AgentSessionConfig } from './session-config.js'
import { createPromptSpeechController } from './speech-prompt.js'

const LINE_CHECK_SHUTDOWN_REPORT_MS = 3_000

interface LineCheckJobOptions {
    ctx: JobContext
    config: WorkerConfig
    sessionConfig: AgentSessionConfig
    sessionId: string
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms)
    })
}

export async function runLineCheckJob(options: LineCheckJobOptions): Promise<void> {
    const { ctx, config, sessionId } = options
    const { instructions, realtime, session } = createRealtimeSession(
        { ...options.sessionConfig, kbLookupEnabled: false },
        config,
    )
    const publisher = new Publisher(ctx.room, Date.now(), sessionId)
    const controller = createPromptSpeechController(session, realtime, sessionId)
    session.on(voice.AgentSessionEventTypes.AgentStateChanged, (event) => {
        controller.onAgentState(event.newState)
    })
    const hangUpLine = createPhoneLineHangup({
        sessionId,
        deleteRoom: () => ctx.deleteRoom(),
        closeRealtime: () => session.close(),
    })
    let started = false
    let ended = false
    const postEnded = async (): Promise<void> => {
        if (ended) {
            return
        }
        ended = true
        publisher.ended('agent_hangup')
        await reportEvent(config, sessionId, {
            event: 'ended',
            occurred_at: new Date().toISOString(),
            end_reason: 'agent_hangup',
        }).catch((err: unknown) => {
            log.warn('line check ended report failed', {
                session_id: sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        })
    }
    ctx.addShutdownCallback(async (): Promise<void> => {
        if (!started || ended) {
            return
        }
        await Promise.race([postEnded(), sleep(LINE_CHECK_SHUTDOWN_REPORT_MS)])
    })
    try {
        await session.start({
            agent: new voice.Agent({ instructions }),
            room: ctx.room,
            inputOptions: { ...USER_RELOAD_INPUT_OPTIONS },
        })
        await ctx.connect()
        await runLineCheck({
            postStarted: async (): Promise<void> => {
                started = true
                await reportSessionStarted(config, sessionId, publisher, {
                    shouldContinue: () => !ended,
                })
            },
            sentence: lineCheckSentence(options.sessionConfig.locale),
            say: (sentence) =>
                controller.prompt(lineCheckInstruction(sentence), {
                    allowInterruptions: false,
                    toolChoice: 'none',
                }),
            postEnded: async (): Promise<void> => {
                await hangUpLine('agent_hangup')
                await postEnded()
            },
            sleep,
        })
        log.info('line check finished', { session_id: sessionId })
    } catch (err: unknown) {
        log.error('line check failed', {
            session_id: sessionId,
            error: err instanceof Error ? err.message : String(err),
        })
        if (!ended) {
            ended = true
            await reportEvent(config, sessionId, {
                event: 'ended',
                occurred_at: new Date().toISOString(),
                end_reason: 'error',
            }).catch(() => undefined)
        }
    }
    ctx.shutdown('line_check_done')
}
