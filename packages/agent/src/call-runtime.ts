import type { WorkerConfig } from './config.js'
import type { VoiceEndReason } from './contracts.js'
import type { Nudger } from './nudge.js'
import { pacingPhaseToNudge } from './nudge.js'
import type { PacingTracker } from './pacing.js'
import type { Publisher } from './publisher.js'
import { log } from './logger.js'
import { probeSessionOpen, reportEvent } from './session-config.js'
import {
    PACING_CHECK_INTERVAL_MS,
    SESSION_OPEN_PROBE_EVERY_SECONDS,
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

export async function reportSessionStarted(
    config: WorkerConfig,
    sessionId: string,
    publisher: Publisher,
): Promise<void> {
    try {
        await reportEvent(config, sessionId, {
            event: 'started',
            occurred_at: new Date().toISOString(),
        })
    } catch (err: unknown) {
        log.warn('started report failed', {
            session_id: sessionId,
            error: err instanceof Error ? err.message : String(err),
        })
    }
    publisher.markMediaStart()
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
