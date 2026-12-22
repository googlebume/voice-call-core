import type { llm } from '@livekit/agents'
import type { WorkerConfig } from './config.js'
import type { HangupRequest } from './early-hangup.js'
import { createEndCallTool } from './end-call-tool.js'
import type { EndCallOutcome } from './end-marker.js'
import { createKbLookupTool } from './kb-tool.js'
import type { AgentSessionConfig } from './session-config.js'

export interface SessionToolsOptions {
    config: WorkerConfig
    sessionConfig: Pick<AgentSessionConfig, 'sessionId' | 'locale' | 'profile' | 'kbLookupEnabled' | 'kbLookupMaxCalls'> &
        Partial<Pick<AgentSessionConfig, 'outcomes'>>
    onEndCall: (outcome: EndCallOutcome) => HangupRequest
    finishInterruptedFarewell: boolean
    isPaused: () => boolean
    /** Tools of the host. The names end_call and lookup_docs belong to the runtime. */
    custom?: HostTools
}

/** Tools by name, each built with `llm.tool({ description, parameters, execute })`. */
export type HostTools = Readonly<Record<string, ReturnType<typeof llm.tool>>>

export type SessionTools = Record<
    string,
    HostTools[string] | ReturnType<typeof createEndCallTool> | ReturnType<typeof createKbLookupTool>
>

export function createSessionTools(options: SessionToolsOptions): SessionTools {
    const { config, sessionConfig } = options
    return {
        ...options.custom,
        end_call: createEndCallTool({
            sessionId: sessionConfig.sessionId,
            locale: sessionConfig.locale,
            profile: sessionConfig.profile,
            ...(sessionConfig.outcomes === undefined ? {} : { outcomes: sessionConfig.outcomes }),
            onEndCall: options.onEndCall,
            finishInterruptedFarewell: options.finishInterruptedFarewell,
            isPaused: options.isPaused,
        }),
        ...(sessionConfig.kbLookupEnabled
            ? {
                  lookup_docs: createKbLookupTool({
                      config,
                      sessionId: sessionConfig.sessionId,
                      maxCalls: sessionConfig.kbLookupMaxCalls,
                      locale: sessionConfig.locale,
                      profile: sessionConfig.profile,
                  }),
              }
            : {}),
    }
}
