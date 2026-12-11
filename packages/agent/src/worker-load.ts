import { ServerOptions } from '@livekit/agents'
import type { WorkerConfig } from './config.js'

export const LOCAL_INFERENCE_PRELOAD_ENV = 'LIVEKIT_AGENTS_PRELOAD_LOCAL_INFERENCE'

/**
 * Every voice model here detects turns on the provider side, so the SDK's bundled local end-of-turn
 * model is never asked for anything. Preloaded, it keeps ~245 MB resident in the inference process
 * the worker forks at boot; inside the worker's memory limit that left a live call thrashing for
 * seconds - the opening line came out after the manager had hung up - until the kernel OOM-killed
 * the process. An explicit value in the environment still wins.
 */
export function skipLocalInferencePreload(env: NodeJS.ProcessEnv): void {
    if ((env[LOCAL_INFERENCE_PRELOAD_ENV] ?? '').trim() === '') {
        env[LOCAL_INFERENCE_PRELOAD_ENV] = 'false'
    }
}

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
