import { cli } from '@livekit/agents'
import { resolveAgentEntry } from './agent-entry.js'
import { loadConfig, type WorkerConfig } from './config.js'
import type { SessionBackend } from './session-config.js'
import { buildServerOptions, skipLocalInferencePreload } from './worker-load.js'

export interface RunWorkerOptions {
    /** The same backend the agent was created with; without it the HTTP settings are required. */
    backend?: SessionBackend
    config?: Partial<WorkerConfig>
}

/**
 * Starts the worker for the entry file, which must default-export {@link createVoiceAgent}. Pass
 * `import.meta.url` of that file. Inside a job process it does nothing: LiveKit imports the entry
 * file again there, only for its default export.
 */
export function runWorker(entryUrl: string, options: RunWorkerOptions = {}): void {
    // Before the worker forks its inference and job processes: they inherit this environment.
    skipLocalInferencePreload(process.env)
    if (process.send) {
        return
    }
    const config: WorkerConfig = {
        ...loadConfig(options.backend === undefined ? {} : { backend: options.backend }),
        ...options.config,
    }
    cli.runApp(buildServerOptions(resolveAgentEntry(entryUrl), config))
}
