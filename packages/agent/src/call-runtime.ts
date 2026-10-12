import type { WorkerConfig } from './config.js'
import type { VoiceEndReason } from './contracts.js'
import type { Nudger } from './nudge.js'
import { pacingPhaseToNudge } from './nudge.js'
import type { PacingTracker } from './pacing.js'
import type { Publisher } from './publisher.js'
import { log } from './logger.js'
import {
    probeSessionOpen,
    reportEvent,
    retryEvent,
    sendEvent,
    type AgentEvent,
    type EventDelivery,
    type EventRetryOptions,
} from './session-config.js'
import {
    PACING_CHECK_INTERVAL_MS,
    SESSION_OPEN_PROBE_EVERY_SECONDS,
    STARTED_REPORT_BACKOFF_MS,
} from './runtime-constants.js'

interface PacingChecksOptions {
    tracker: PacingTracker
    nudger: Nudger
    startedAtMs: number
}

export function startPacingChecks(options: PacingChecksOptions): ReturnType<typeof setInterval> {
    return setInterval(() => {
        const pacing = options.tracker.check(Date.now() - options.startedAtMs)
        if (!pacing.changed) {
            return
        }
        const trigger = pacingPhaseToNudge(pacing.phase)
        if (trigger !== null) {
            options.nudger.nudge(trigger)
        }
    }, PACING_CHECK_INTERVAL_MS)
}

interface OrchestratorDeadlineProbeOptions {
    config: WorkerConfig
    sessionId: string
    isPastEndBy: (elapsedSeconds: number) => boolean
    isHangupCommitted: () => boolean
    commitHangup: () => void
    clearManagerEndTimer: () => void
    endAfterFarewell: () => void
}

export function createOrchestratorDeadlineProbe(
    options: OrchestratorDeadlineProbeOptions,
): (elapsedSeconds: number) => void {
    let inFlight = false
    let lastProbeAtSeconds: number | null = null
    return (elapsedSeconds: number): void => {
        if (
            options.isHangupCommitted() ||
            inFlight ||
            !options.isPastEndBy(elapsedSeconds) ||
            (lastProbeAtSeconds !== null &&
                elapsedSeconds - lastProbeAtSeconds < SESSION_OPEN_PROBE_EVERY_SECONDS)
        ) {
            return
        }
        inFlight = true
        lastProbeAtSeconds = elapsedSeconds
        void probeSessionOpen(options.config, options.sessionId)
            .then((probe) => {
                if (probe !== 'closed' || options.isHangupCommitted()) {
                    return
                }
                options.commitHangup()
                options.clearManagerEndTimer()
                log.warn('session was closed by the orchestrator deadline, ending the call', {
                    session_id: options.sessionId,
                    elapsed_seconds: Math.round(elapsedSeconds),
                })
                options.endAfterFarewell()
            })
            .finally(() => {
                inFlight = false
            })
    }
}

export interface StartedRetryOptions {
    shouldContinue: () => boolean
    backoffMs?: readonly number[]
    sleep?: (ms: number) => Promise<void>
}

export async function reportSessionStarted(
    config: WorkerConfig,
    sessionId: string,
    publisher: Publisher,
    retry: StartedRetryOptions,
): Promise<void> {
    const event: AgentEvent = {
        event: 'started',
        occurred_at: new Date().toISOString(),
    }
    let delivery: EventDelivery = 'retryable'
    try {
        delivery = await sendEvent(config, sessionId, event)
    } catch (err: unknown) {
        log.warn('started report failed', {
            session_id: sessionId,
            error: err instanceof Error ? err.message : String(err),
        })
    }
    publisher.markMediaStart()
    if (delivery === 'retryable') {
        const options: EventRetryOptions = {
            backoffMs: retry.backoffMs ?? STARTED_REPORT_BACKOFF_MS,
            shouldContinue: retry.shouldContinue,
        }
        if (retry.sleep !== undefined) {
            options.sleep = retry.sleep
        }
        void retryStartedInBackground(config, sessionId, event, options)
    }
}

async function retryStartedInBackground(
    config: WorkerConfig,
    sessionId: string,
    event: AgentEvent,
    options: EventRetryOptions,
): Promise<void> {
    try {
        const delivery = await retryEvent(config, sessionId, event, options)
        if (delivery !== 'delivered') {
            log.warn('started report not delivered after retries', { session_id: sessionId, delivery })
        }
    } catch (err: unknown) {
        log.warn('started report retry failed', {
            session_id: sessionId,
            error: err instanceof Error ? err.message : String(err),
        })
    }
}

export function reportManagerReturned(config: WorkerConfig, sessionId: string): void {
    void reportEvent(config, sessionId, {
        event: 'manager_returned',
        occurred_at: new Date().toISOString(),
    }).catch((err: unknown) => {
        log.warn('manager_returned report failed', {
            session_id: sessionId,
            error: err instanceof Error ? err.message : String(err),
        })
    })
}

/**
 * A course call that ran past its planned length is a timeout even after a proper goodbye:
 * how the call ended and whether it fit the clock are separate facts.
 */
export function resolveAgentEndReason(isOvertime: boolean): VoiceEndReason {
    return isOvertime ? 'timeout' : 'agent_hangup'
}
