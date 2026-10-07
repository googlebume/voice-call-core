import { ServerOptions } from '@livekit/agents'
import type { WorkerConfig } from './config.js'

export interface JobCountingWorker {
    readonly activeJobs: readonly unknown[]
}

export type WorkerServerSettings = Pick<
    WorkerConfig,
    'idleProcesses' | 'loadThreshold' | 'httpPort' | 'maxConcurrentJobs'
>

export function computeLoad(
    cpuLoad: number,
    activeJobs: number,
    maxJobs: number,
    loadThreshold: number,
): number {
    return activeJobs >= maxJobs ? Math.max(1, loadThreshold) : cpuLoad
}

export function createJobLimitedLoad<W extends JobCountingWorker>(
    cpuLoad: (worker: W) => Promise<number>,
    maxJobs: number,
    loadThreshold: number,
): (worker: W) => Promise<number> {
    return async (worker: W): Promise<number> => {
        const load = await cpuLoad(worker)
        return computeLoad(load, worker.activeJobs.length, maxJobs, loadThreshold)
    }
}

export function buildServerOptions(agent: string, settings: WorkerServerSettings): ServerOptions {
    const base = {
        agent,
        numIdleProcesses: settings.idleProcesses,
        loadThreshold: settings.loadThreshold,
        port: settings.httpPort,
    }
    if (settings.maxConcurrentJobs === null) {
        return new ServerOptions(base)
    }
    const cpuLoad = new ServerOptions(base).loadFunc
    return new ServerOptions({
        ...base,
        loadFunc: createJobLimitedLoad(cpuLoad, settings.maxConcurrentJobs, settings.loadThreshold),
    })
}
