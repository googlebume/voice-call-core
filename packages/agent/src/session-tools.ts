import type { WorkerConfig } from './config.js'
import type { HangupRequest } from './early-hangup.js'
import { createEndCallTool } from './end-call-tool.js'
import type { EndCallOutcome } from './end-marker.js'
import { createKbLookupTool } from './kb-tool.js'
import type { AgentSessionConfig } from './session-config.js'

export interface SessionToolsOptions {
    config: WorkerConfig
    sessionConfig: Pick<AgentSessionConfig, 'sessionId' | 'locale' | 'mode' | 'kbLookupEnabled' | 'kbLookupMaxCalls'>
    onEndCall: (outcome: EndCallOutcome) => HangupRequest
    finishInterruptedFarewell: boolean
    isPaused: () => boolean
}

export type SessionTools = Record<
    string,
    ReturnType<typeof createEndCallTool> | ReturnType<typeof createKbLookupTool>
>

export function createSessionTools(options: SessionToolsOptions): SessionTools {
    const { config, sessionConfig } = options
    return {
        end_call: createEndCallTool({
            sessionId: sessionConfig.sessionId,
            locale: sessionConfig.locale,
            mode: sessionConfig.mode,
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
                  }),
              }
            : {}),
    }
}
