import { defineAgent, voice, type JobContext } from '@livekit/agents'
import { ParticipantKind } from '@livekit/rtc-node'
import { loadConfig, type WorkerConfig } from './config.js'
import { configurePrompts, resolvePrompt, type PromptOverrides } from './prompts.js'
import { registerRealtimeProvider, type RealtimeModelFactory } from './providers.js'
import type { AgentSessionConfig, SessionBackend } from './session-config.js'
import { ControlHandler } from './control.js'
import {
    type VoiceEndReason,
    type VoiceSessionOutcome,
} from './contracts.js'
import { HangupFloor, HARD_FLOOR_SECONDS, type HangupRequest } from './early-hangup.js'
import {
    detectUserEndSignal,
    fallbackOutcome,
    userEndInstruction,
    type UserEndSignal,
} from './call-ending.js'
import { startCallOrEnd } from './call-start.js'
import { type EndCallOutcome, outcomeForProfile } from './end-marker.js'
import { looksLikeFarewell } from './farewell.js'
import {
    createBrowserAudioReadyWaiter,
    startAgentFirstGreeting,
    startResumeGreeting,
} from './greeting.js'
import { endWhenSilent } from './hangup.js'
import { LatencyTracker } from './latency.js'
import { log } from './logger.js'
import { userSilenceWatchFor } from './user-silence.js'
import {
    INTERVIEW_SILENCE_HINT_MS,
    InterviewSilenceHint,
    interviewSilenceHintInstruction,
} from './interview-silence-hint.js'
import { UserSilenceRunner } from './user-silence-runtime.js'
import { restoreUserScript } from './transcript-script.js'
import { createNudgeDeliverer, Nudger, pacingPhaseToNudge } from './nudge.js'
import { PacingTracker } from './pacing.js'
import {
    interruptPromptedSpeeches,
    interruptSpeechCreatedWhilePaused,
    mustSilenceWhilePaused,
} from './pause-guard.js'
import { runLineCheckJob } from './line-check-runtime.js'
import {
    PHONE_FIRST_LINE_RETRY_MS,
    PhoneTiming,
    acceptsControlMessages,
    isPhoneChannel,
    prewarmsRealtime,
    requestPhoneOpening,
    startPhoneFirstLine,
    type PhoneFirstLine,
} from './phone.js'
import {
    PHONE_END_REPORT_WAIT_MS,
    PHONE_HANGUP_TIMEOUT_MS,
    PHONE_TURN_REPORT_FLUSH_TIMEOUT_MS,
    attachCalleeHangup,
    createPhoneLineHangup,
    startPhoneCallOrStop,
} from './phone-runtime.js'
import { USER_RELOAD_INPUT_OPTIONS, type UserPresence } from './presence.js'
import { Publisher } from './publisher.js'
import { createRealtimeSession, supportsContextOnlyInstructions } from './realtime-model.js'
import { DEFAULT_REALTIME_HEALTH, RealtimeHealth } from './realtime-health.js'
import { DEFAULT_RESPONSE_WATCHDOG, ResponseWatchdog } from './response-watchdog.js'
import { CallClock } from './call-clock.js'
import { ClosingSupervisor, wrapUpInstruction } from './closing.js'
import { extractQuestions } from './question-variety.js'
import { RepetitionGuard } from './repetition.js'
import { watchTurnForLoop } from './turn-loop.js'
import { buildResumeChatContext } from './resume-context.js'
import { createPromptSpeechController, type PromptedSpeech } from './speech-prompt.js'
import { createSessionTools, type HostTools } from './session-tools.js'
import { createResumeReaction } from './resume-reaction.js'
import { TurnTracker } from './turn-tracker.js'
import { createUnrecoverableEnd, type UnrecoverableReason } from './unrecoverable-end.js'
import { JobLifecycle, mapAgentState, startJobOrStop } from './job-runtime.js'
import { attachUserPresence } from './presence-runtime.js'
import { loadSessionConfigOrStop } from './session-bootstrap.js'
import { createUsageReporter } from './usage-reporting.js'
import {
    createServerDeadlineProbe,
    reportUserReturned,
    reportSessionStarted,
    resolveAgentEndReason,
    startPacingChecks,
} from './call-runtime.js'
import { registerShutdownRuntime } from './shutdown-runtime.js'
import {
    INTERVIEW_SILENT_RESPONSE_NUDGE_INSTRUCTION,
    CLOSING_AFTER_AGENT_TURN_MS,
    CLOSING_CHECK_INTERVAL_MS,
    CLOSING_SPEAK_AFTER_SILENCE_MS,
    CLOSING_SPOKEN_ONLY_SPEAK_AFTER_SILENCE_MS,
    CLOSING_URGENT_SPEAK_AFTER_SILENCE_MS,
    FAREWELL_HANGUP_DELAY_MS,
    FINAL_WRAP_UP_ATTEMPT,
    GEMINI_HANGUP_FLUSH_DELAY_MS,
    GEMINI_INTERRUPTED_REPLY_INSTRUCTION,
    HANGUP_FLUSH_DELAY_MS,
    HANGUP_SILENCE_MAX_WAIT_MS,
    HANGUP_SILENCE_POLL_MS,
    USER_END_NUDGE_FALLBACK_MS,
    USER_END_REPLY_TIMEOUT_MS,
    QUESTION_SIMILARITY,
    QUESTION_WINDOW_SIZE,
    REALTIME_RECOVERY_CHECK_INTERVAL_MS,
    SILENT_RESPONSE_NUDGE_INSTRUCTION,
} from './runtime-constants.js'

/** An agent whose spoken turns are watched for an in-turn loop (see turn-loop.ts). */
class LoopGuardedAgent extends voice.Agent {
    constructor(
        options: ConstructorParameters<typeof voice.Agent>[0],
        private readonly onLoop: (turnText: string) => void,
    ) {
        super(options)
    }

    override async transcriptionNode(
        ...args: Parameters<voice.Agent['transcriptionNode']>
    ): ReturnType<voice.Agent['transcriptionNode']> {
        const stream = await super.transcriptionNode(...args)
        return stream === null ? null : watchTurnForLoop(stream, this.onLoop)
    }
}

/** What a custom tool factory and the hooks know about the call. */
export interface CallContext {
    sessionId: string
    config: AgentSessionConfig
    job: JobContext
}

export interface VoiceAgentOptions {
    /** Replaces the HTTP API of the voice core server with your own configuration and event store. */
    backend?: SessionBackend
    /** Worker settings; read from the environment by default (see .env.example). */
    config?: Partial<WorkerConfig>
    /** Overrides of the built-in stage directions, see prompts.ts. */
    prompts?: PromptOverrides
    /** Voice providers besides OpenAI and Gemini. */
    providers?: Readonly<Record<string, RealtimeModelFactory>>
    /** Tools of the host for this call; end_call and lookup_docs are always the runtime's own. */
    tools?: (call: CallContext) => HostTools | Promise<HostTools>
    /** Runs before the model is created: adjust the configuration, e.g. load a prompt. */
    prepare?: (call: CallContext) => AgentSessionConfig | Promise<AgentSessionConfig>
}

/**
 * Builds the LiveKit agent. Use it as the default export of the entry file you hand to
 * {@link runWorker}: LiveKit starts a process per call and imports that file there.
 */
export function createVoiceAgent(options: VoiceAgentOptions = {}): ReturnType<typeof defineAgent> {
    if (options.prompts !== undefined) {
        configurePrompts(options.prompts)
    }
    for (const [name, factory] of Object.entries(options.providers ?? {})) {
        registerRealtimeProvider(name, factory)
    }
    const config: WorkerConfig = {
        ...loadConfig(options.backend === undefined ? {} : { backend: options.backend }),
        ...options.config,
    }
    return defineAgent({
        entry: (ctx) => runCall(ctx as JobContext, config, options),
    })
}

async function runCall(ctx: JobContext, config: WorkerConfig, options: VoiceAgentOptions): Promise<void> {
    const job = await startJobOrStop(ctx, config)
    if (job === null) {
        return
    }
    const { metadata, roomName, sessionId } = job
    const lifecycle = new JobLifecycle(sessionId)

    const loadedConfig = await loadSessionConfigOrStop({
        ctx,
        config,
        metadata,
        sessionId,
        roomName,
        markEnded: lifecycle.markEnded,
    })
    if (loadedConfig === null) {
        return
    }
    const sessionConfig =
        (await options.prepare?.({ sessionId, config: loadedConfig, job: ctx })) ?? loadedConfig
    const promptContext = { profile: sessionConfig.profile, locale: sessionConfig.locale }
    const customTools = await options.tools?.({ sessionId, config: sessionConfig, job: ctx })
    const channel = sessionConfig.channel
    const phoneCall = isPhoneChannel(channel)
    // Token-billed providers open their session during ringing; the call itself still starts
    // at the answer. Line checks keep their own short flow.
    // LiveKit answers an incoming call only when the agent's audio is in the room, so there the
    // session is opened first whatever it costs: waiting for the answer would be waiting forever.
    const inbound = channel === 'phone' && sessionConfig.direction === 'inbound'
    const holdsFirstLine = channel === 'phone' && prewarmsRealtime(sessionConfig)
    const prewarm = holdsFirstLine || inbound
    const phoneTiming = channel === 'phone' ? new PhoneTiming(sessionId, prewarm) : null
    const markCallActive = (): void => {
        phoneTiming?.mark('call_active')
    }
    if (
        phoneCall &&
        !prewarm &&
        !(await startPhoneCallOrStop({ ctx, config, sessionId, channel, onActive: markCallActive }))
    ) {
        return
    }
    if (channel === 'line_check') {
        await runLineCheckJob({ ctx, config, sessionConfig, sessionId })
        return
    }

    const { instructions: agentInstructions, realtime, session } = createRealtimeSession(
        sessionConfig,
        config,
    )
    const reportUsageIfAny = createUsageReporter(session, realtime, config, sessionId)
    const hangupFloor = new HangupFloor(sessionConfig.locale, sessionConfig.profile)
    let startedAtMs = Date.now()
    let callClock = new CallClock(startedAtMs, () => Date.now())
    const publisher = new Publisher(
        ctx.room,
        startedAtMs,
        sessionId,
        sessionConfig.transcriptOffsetBaseMs,
    )
    let control!: ControlHandler
    const tracker = new TurnTracker(
        publisher,
        config,
        sessionId,
        (outcome) =>
            // Legacy [END_CALL] text marker: same treatment as the tool, since the
            // farewell it was appended to is still playing.
            commitHangup(outcomeForProfile(outcome, sessionConfig.profile, sessionConfig.outcomes), 'marker'),
        sessionConfig.turnIndexBase,
        undefined,
        sessionConfig.outcomes.length > 0 ? sessionConfig.outcomes.map((outcome) => outcome.id) : undefined,
    )
    const duplexTimeline = realtime.duplexTimeline
    if (duplexTimeline !== null) {
        tracker.enableDuplexTranscript()
        duplexTimeline.subscribe({
            onSessionStarted: () => {
                tracker.onDuplexSessionStarted()
            },
            onDelta: (speaker, delta) => {
                tracker.onDuplexDelta(speaker, delta)
            },
        })
    }
    control = new ControlHandler({
        room: ctx.room,
        session,
        publisher,
        tracker,
        config,
        sessionId,
        ctx,
        onEnded: lifecycle.markEnded,
        onBeforeEnded: reportUsageIfAny,
        onDetached: lifecycle.markDetached,
        onPauseChanged: (paused) => {
            handlePauseChanged(paused)
        },
        acceptsControl: acceptsControlMessages(channel),
        ...(phoneCall
            ? {
                  hangUpLine: createPhoneLineHangup({
                      sessionId,
                      deleteRoom: () => ctx.deleteRoom(),
                      closeRealtime: () => session.close(),
                      timeoutMs: PHONE_HANGUP_TIMEOUT_MS,
                  }),
                  turnFlushTimeoutMs: PHONE_TURN_REPORT_FLUSH_TIMEOUT_MS,
              }
            : {}),
    })

    // A browser is visible in the room before it has attached remote audio. Gemini's native
    // audio can start in that gap, leaving the opening turn text-only. The browser sends this
    // acknowledgement after `startAudio()`; the existing greeting timeout remains a fallback
    // for older browser builds that do not yet send it.
    const greetingListener = phoneCall ? null : createBrowserAudioReadyWaiter(ctx, sessionId)
    const waitForGreetingListener = greetingListener?.waitForListener ?? ((): Promise<void> => Promise.resolve())
    const disposeGreetingListener = (): void => {
        greetingListener?.dispose()
    }
    let phoneFirstLine: PhoneFirstLine | null = null

    let agentTurnCount = 0
    let farewellTimer: ReturnType<typeof setTimeout> | null = null
    let hangupCommitted = false
    let userSpeaking = false
    // The agent-first greeting is deliberately delayed until browser audio is playable. If
    // the user speaks in that small window, generating the canned greeting afterwards
    // races their real first turn and can leave either realtime provider waiting forever.
    // Only words count as having spoken: a VAD blip from noise that is already over must not
    // cost the call its greeting, or the agent waits silently for a user who said nothing.
    let userSaidWords = false
    const userHasSpoken = (): boolean => userSpeaking || userSaidWords
    let agentSpeaking = false
    let agentThinking = false
    let lastLineActivityAtMs = 0
    let lastLineEvent: 'agent_idle' | 'other' = 'other'
    let closingContextAttempt: number | null = null
    let closingDeferredLoggedAttempt: number | null = null
    let finalClosingPushDone = false
    let closingSpeech: PromptedSpeech | null = null
    // Set once ClosingSupervisor hands out an attempt the line was too busy to receive;
    // cleared only once pushClosing actually delivers it. Keeps the call from going a whole
    // escalateEverySeconds window - or longer, on a chatty call - without a single hint to wrap up.
    let pendingClosingAttempt: number | null = null
    let geminiInterruptedReplyRecovery = false
    const realtimeHealth = new RealtimeHealth({ ...DEFAULT_REALTIME_HEALTH, now: () => Date.now() })
    const responseWatchdog = new ResponseWatchdog({
        ...DEFAULT_RESPONSE_WATCHDOG,
        now: () => Date.now(),
    })
    const interview = sessionConfig.profile === 'interview'
    const silence = userSilenceWatchFor(sessionConfig.profile, {
        silenceMs: config.userSilenceMs,
        maxPrompts: config.userSilenceMaxPrompts,
        now: Date.now,
    })
    const silenceHint = interview
        ? new InterviewSilenceHint({ silenceMs: INTERVIEW_SILENCE_HINT_MS, now: Date.now })
        : null
    let silenceHintSpeech: PromptedSpeech | null = null
    let userReplyAwaited = false
    let silentNudgeReply: PromptedSpeech | null = null
    let userEndTimer: ReturnType<typeof setTimeout> | null = null
    let userEndFallbackTimer: ReturnType<typeof setTimeout> | null = null
    let userEndNudgeReply: PromptedSpeech | null = null
    const promptSpeechController = createPromptSpeechController(session, realtime, sessionId)
    const promptSpeech = promptSpeechController.prompt

    const clearFarewellTimer = (): void => {
        if (hangupCommitted || farewellTimer === null) {
            return
        }
        clearTimeout(farewellTimer)
        farewellTimer = null
    }

    const clearUserEndTimer = (): void => {
        if (userEndTimer !== null) {
            clearTimeout(userEndTimer)
            userEndTimer = null
        }
        if (userEndFallbackTimer !== null) {
            clearTimeout(userEndFallbackTimer)
            userEndFallbackTimer = null
        }
    }

    // The transcript item lands while its audio is still playing, so both hangup paths wait
    // for the agent to actually stop talking. Otherwise the longest turn of the call - the
    // wrap-up, where it collects what is open, names a reason to go and says goodbye - gets
    // cut mid-sentence by a stopwatch.
    const endAfterFarewell = (reason: VoiceEndReason, outcome: VoiceSessionOutcome): void => {
        void endWhenSilent({
            isSpeaking: () => agentSpeaking,
            end: () => {
                // Silence, abuse and the timer pass dialog outcomes; an interview keeps only its own.
                control.endSession(reason, outcomeForProfile(outcome, sessionConfig.profile, sessionConfig.outcomes))
            },
            sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
            pollMs: HANGUP_SILENCE_POLL_MS,
            maxWaitMs: HANGUP_SILENCE_MAX_WAIT_MS,
            onTimeout: () => {
                log.warn('agent still speaking at the hangup deadline, ending anyway', {
                    session_id: sessionId,
                })
            },
        })
    }

    // The model said goodbye without calling end_call. Once the agent has said goodbye it hangs
    // up: what the user says afterwards does not call it off. On a phone line it used to -
    // every "ну" or line noise transcribed after the goodbye cancelled the hangup, the silence
    // prompts woke up and the agent kept talking after its own "бувай". Only a pause or the
    // end of the call stops it.
    const scheduleFarewellHangup = (): void => {
        clearFarewellTimer()
        farewellTimer = setTimeout(() => {
            farewellTimer = null
            endAfterFarewell(agentEndReason(), '')
        }, FAREWELL_HANGUP_DELAY_MS)
    }

    /**
     * The model decided the call is over. Its farewell is usually still playing right now, and
     * nothing the user says afterwards calls this off - otherwise the agent keeps saying
     * goodbye without ever hanging up.
     *
     * A hangup called inside the call's first dozen seconds is turned down instead: the agent
     * is told to carry on. Past that, every hangup the model asks for - success, refusal, or
     * timeout, its own call - is honoured at once; `source` says who asked, the tool's own
     * result already steers the model, so only the marker path needs the agent pushed back
     * into the conversation.
     */
    const commitHangup = (outcome: EndCallOutcome, source: 'tool' | 'marker'): HangupRequest => {
        if (hangupCommitted) {
            return 'committed'
        }
        const decision = hangupFloor.request((Date.now() - startedAtMs) / 1000)
        if (decision.kind === 'defer') {
            log.info('hangup below the hard floor, carrying on', {
                session_id: sessionId,
                source,
                outcome,
                attempt: decision.attempt,
                elapsed_seconds: Math.round((Date.now() - startedAtMs) / 1000),
            })
            clearFarewellTimer()
            carryOn(decision.instruction, source)
            return 'deferred'
        }
        hangupCommitted = true
        clearUserEndTimer()
        if (farewellTimer !== null) {
            clearTimeout(farewellTimer)
        }
        const flushDelayMs =
            realtime.provider === 'gemini' ? GEMINI_HANGUP_FLUSH_DELAY_MS : HANGUP_FLUSH_DELAY_MS
        farewellTimer = setTimeout(() => {
            farewellTimer = null
            endAfterFarewell(agentEndReason(), outcome)
        }, flushDelayMs)
        return 'committed'
    }

    const tools = createSessionTools({
        config,
        sessionConfig,
        onEndCall: (outcome) => commitHangup(outcome, 'tool'),
        finishInterruptedFarewell: realtime.canGenerateReply,
        isPaused: () => callClock.isPaused(),
        ...(customTools === undefined ? {} : { custom: customTools }),
    })

    const resumeContext = buildResumeChatContext(sessionConfig.history)
    const agent = new LoopGuardedAgent(
        {
            instructions: agentInstructions,
            tools,
            ...(resumeContext === null ? {} : { chatCtx: resumeContext }),
        },
        (turnText) => {
            // The model repeats a sentence it has already said in this turn. Stop the turn here:
            // the rest is the same words again. A farewell in it still ends the call through the
            // usual ConversationItemAdded path, now with the cut text.
            log.warn('agent turn started to repeat itself, interrupting it', {
                session_id: sessionId,
                turn_chars: turnText.length,
            })
            void session.interrupt()
        },
    )

    const repetitionGuard = new RepetitionGuard()
    // Questions get their own guard: they are short, near-identical when repeated, and worth
    // remembering for the whole call - the reply guard's defaults are tuned for long turns.
    const questionGuard = new RepetitionGuard(QUESTION_WINDOW_SIZE, QUESTION_SIMILARITY)
    const pacingTracker = new PacingTracker(
        sessionConfig.softMinSeconds,
        sessionConfig.softMaxSeconds,
    )
    const nudger = new Nudger(
        createNudgeDeliverer(
            agent,
            agentInstructions,
            sessionConfig.locale,
            supportsContextOnlyInstructions(realtime.provider),
        ),
        sessionConfig.locale,
        Date.now,
        sessionConfig.profile,
    )
    // The closing push has its own deliverer: the nudger throttles and budgets its nudges,
    // which is right for pacing hints and wrong for "your time is up, land the call".
    const closingDeliver = createNudgeDeliverer(
        agent,
        agentInstructions,
        sessionConfig.locale,
        supportsContextOnlyInstructions(realtime.provider),
    )
    const closing = new ClosingSupervisor({
        wrapUpAfterSeconds: sessionConfig.wrapUpAfterSeconds,
        overtimeAfterSeconds: sessionConfig.overtimeAfterSeconds,
        endBySeconds: sessionConfig.endBySeconds,
    })

    const modelIsIdle = (): boolean =>
        !agentSpeaking &&
        !agentThinking &&
        closingSpeech === null &&
        userEndNudgeReply === null &&
        silentNudgeReply === null &&
        !geminiInterruptedReplyRecovery

    const userSilenceBlocked = (): boolean =>
        callClock.isPaused() ||
        presence.waiting ||
        hangupCommitted ||
        lifecycle.ended ||
        lifecycle.isDetached ||
        unrecoverableEnd.handled ||
        !modelIsIdle() ||
        userSpeaking ||
        userReplyAwaited ||
        closingSpeech !== null ||
        pendingClosingAttempt !== null ||
        userEndTimer !== null ||
        userEndFallbackTimer !== null ||
        userEndNudgeReply !== null ||
        farewellTimer !== null ||
        agentTurnCount === 0 ||
        silenceHintSpeech !== null ||
        (silenceRunner?.speaking ?? false)

    const silenceRunner =
        silence === null
            ? null
            : new UserSilenceRunner({
                  watch: silence,
                  locale: sessionConfig.locale,
                  profile: sessionConfig.profile,
                  sessionId,
                  isBlocked: userSilenceBlocked,
                  promptSpeech,
                  isHangupCommitted: () => hangupCommitted,
                  endCall: () => {
                      clearUserEndTimer()
                      clearFarewellTimer()
                      hangupCommitted = true
                      endAfterFarewell(agentEndReason(), 'refusal')
                  },
              })

    const cancelSilencePrompt = (): void => {
        if (agentSpeaking) {
            return
        }
        if (silenceRunner?.cancel() === true) {
            log.info('user silence prompt cancelled, the other person spoke first', { session_id: sessionId })
        }
    }

    const markLineSpeech = (): void => {
        if (silenceHintSpeech === null) {
            silenceHint?.onSpeech()
        }
    }

    const tickSilenceHint = (): void => {
        if (silenceHint === null || !silenceHint.check(userSilenceBlocked())) {
            return
        }
        log.info('interview silence hint spoken', { session_id: sessionId })
        try {
            const handle = promptSpeech(interviewSilenceHintInstruction(sessionConfig.locale), { toolChoice: 'none' })
            silenceHintSpeech = handle
            void handle
                .waitForPlayout()
                .catch(() => undefined)
                .then(() => {
                    if (silenceHintSpeech === handle) {
                        silenceHintSpeech = null
                    }
                })
        } catch (err: unknown) {
            silenceHintSpeech = null
            log.warn('interview silence hint generation failed', {
                session_id: sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        }
    }

    const pushClosing = (attempt: number): boolean => {
        if (hangupCommitted) {
            return true
        }
        if (callClock.isPaused()) {
            return false
        }
        const quietForMs = Date.now() - lastLineActivityAtMs
        const idle = modelIsIdle() && !userSpeaking
        const instruction = wrapUpInstruction(attempt, sessionConfig.locale, sessionConfig.profile)
        const urgent = closing.isPastEndBy(callClock.elapsedSeconds())
        const contextOnly = supportsContextOnlyInstructions(realtime.provider)
        const speakAfterSilenceMs = contextOnly
            ? CLOSING_SPEAK_AFTER_SILENCE_MS
            : CLOSING_SPOKEN_ONLY_SPEAK_AFTER_SILENCE_MS
        const shouldSpeak =
            idle &&
            (quietForMs >= speakAfterSilenceMs ||
                (urgent &&
                    (quietForMs >= CLOSING_URGENT_SPEAK_AFTER_SILENCE_MS ||
                        (lastLineEvent === 'agent_idle' && quietForMs >= CLOSING_AFTER_AGENT_TURN_MS))))
        if (shouldSpeak) {
            log.info('closing push spoken', { session_id: sessionId, attempt, urgent })
            if (closingContextAttempt !== attempt) {
                void closingDeliver(instruction).catch((err: unknown) => {
                    log.warn('closing instruction delivery rejected', {
                        session_id: sessionId,
                        error: err instanceof Error ? err.message : String(err),
                    })
                })
            }
            try {
                const handle = promptSpeech(instruction)
                closingSpeech = handle
                void handle
                    .waitForPlayout()
                    .catch(() => undefined)
                    .then(() => {
                        if (closingSpeech === handle) {
                            closingSpeech = null
                        }
                    })
            } catch (err: unknown) {
                closingSpeech = null
                log.warn('closing reply generation failed', {
                    session_id: sessionId,
                    error: err instanceof Error ? err.message : String(err),
                })
                return false
            }
            closingContextAttempt = attempt
            return true
        }
        if (
            contextOnly &&
            closingContextAttempt !== attempt &&
            idle &&
            lastLineEvent === 'agent_idle' &&
            quietForMs >= CLOSING_AFTER_AGENT_TURN_MS
        ) {
            closingContextAttempt = attempt
            log.info('closing instruction delivered to context', { session_id: sessionId, attempt })
            void closingDeliver(instruction).catch((err: unknown) => {
                log.warn('closing instruction delivery rejected', {
                    session_id: sessionId,
                    error: err instanceof Error ? err.message : String(err),
                })
            })
            return false
        }
        if (closingContextAttempt !== attempt && closingDeferredLoggedAttempt !== attempt) {
            closingDeferredLoggedAttempt = attempt
            log.info('closing push deferred, the line is busy', {
                session_id: sessionId,
                attempt,
                user_speaking: userSpeaking,
                agent_speaking: agentSpeaking,
                agent_thinking: agentThinking,
                quiet_for_ms: quietForMs,
            })
        }
        return false
    }

    /**
     * Агент заговорює першим одразу після повернення співрозмовника. Тексту репліки тут немає
     * навмисно: моделі дається рамка поведінки, а слова вона добирає щоразу заново -
     * інакше на другому ж поверненні це прозвучало б як автовідповідач.
     */
    const deliverResumeReaction = createResumeReaction({
        sessionConfig,
        sessionId,
        deliverInstruction: closingDeliver,
        promptSpeech,
        tracker,
    })

    /**
     * Turns a refused hangup back into conversation. The developer message is what actually
     * carries the instruction; the spoken reply only happens on the marker path, because the
     * tool's own result already makes the model answer, and two pushes would talk over each
     * other. Either way the line has to be free - cutting into a live turn reads as a glitch.
     */
    const carryOn = (instruction: string, source: 'tool' | 'marker'): void => {
        void closingDeliver(instruction).catch((err: unknown) => {
            log.warn('carry-on instruction delivery rejected', {
                session_id: sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        })
        if (source === 'tool' || userSpeaking || agentSpeaking || callClock.isPaused()) {
            return
        }
        try {
            promptSpeech(instruction)
        } catch (err: unknown) {
            log.warn('carry-on reply generation failed', {
                session_id: sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        }
    }

    const agentEndReason = (): VoiceEndReason =>
        resolveAgentEndReason(closing.isOvertime(callClock.elapsedSeconds()))

    // Whether the model stayed silent or answered without finishing the goodbye and calling
    // end_call (a short acknowledgement and nothing more has been observed in practice), the
    // decision to actually end the call belongs to the model, not to the app. Tools stay
    // available so it can call end_call itself; only if even this explicit push produces
    // nothing does the app fall back to ending it on its own.
    const pushUserEndNudge = (signal: UserEndSignal): void => {
        if (hangupCommitted || callClock.isPaused()) {
            return
        }
        if (!userSpeaking && !agentSpeaking && userEndNudgeReply === null) {
            try {
                const handle = promptSpeech(userEndInstruction(signal, sessionConfig.locale, sessionConfig.profile))
                userEndNudgeReply = handle
                void handle
                    .waitForPlayout()
                    .catch(() => undefined)
                    .then(() => {
                        if (userEndNudgeReply === handle) {
                            userEndNudgeReply = null
                        }
                    })
            } catch (err: unknown) {
                userEndNudgeReply = null
                log.warn('user end nudge reply generation failed', {
                    session_id: sessionId,
                    error: err instanceof Error ? err.message : String(err),
                })
            }
        }
        userEndFallbackTimer = setTimeout(() => {
            userEndFallbackTimer = null
            if (hangupCommitted) {
                return
            }
            endAfterFarewell(agentEndReason(), fallbackOutcome(signal))
        }, USER_END_NUDGE_FALLBACK_MS)
    }

    // Delivering an instruction here (rather than only watching for the tool call) used to
    // race the model's own reply: the base "Ending the call" guidance already makes it say
    // goodbye and call end_call on its own the moment the user's utterance lands, and a
    // developer-message update landing mid-generation could interrupt that in-flight speech.
    // The end_call tool then treated the interruption as real and appended its own "finish
    // the goodbye" line - the same closing phrase playing twice before the hangup. The timer
    // below stays purely a safety net for the rare case the model never calls end_call.
    const requestClosingReply = (signal: UserEndSignal): void => {
        if (hangupCommitted || userEndTimer !== null || callClock.isPaused()) {
            return
        }
        const agentTurnCountAtSignal = agentTurnCount
        userEndTimer = setTimeout(() => {
            userEndTimer = null
            if (hangupCommitted) {
                return
            }
            if (agentTurnCount === agentTurnCountAtSignal) {
                log.warn('model did not answer the other person end signal', {
                    session_id: sessionId,
                    signal,
                })
            }
            pushUserEndNudge(signal)
        }, USER_END_REPLY_TIMEOUT_MS)
    }

    const latency = new LatencyTracker(session, sessionId)

    session.on(voice.AgentSessionEventTypes.UserInputTranscribed, (event) => {
        const transcript = realtime.pinsInputLanguage || sessionConfig.followSpokenLanguage
            ? event.transcript
            : restoreUserScript(event.transcript, sessionConfig.locale)
        // Only words count as the user breaking the silence: a VAD blip or an empty
        // transcript must not reset the silence prompts, or the call never hangs up.
        if (transcript.trim() !== '') {
            userSaidWords = true
            cancelSilencePrompt()
            markLineSpeech()
            latency.onUserTranscript()
            silence?.onUserActivity()
            // Gemini sends the final transcript only together with its finished reply, so a
            // reply that never starts would never arm the watchdog. Other providers finalize
            // the user's turn on their own, and their late interim text (GPT-Live lags a
            // second) could arm it after the agent has already answered.
            if (!event.isFinal && realtime.provider === 'gemini') {
                responseWatchdog.onUserWords()
            }
        }
        tracker.onUserText(transcript, event.isFinal)
        if (event.isFinal) {
            realtimeHealth.onHealthy()
            const signal = detectUserEndSignal(transcript, sessionConfig.locale)
            if (signal !== null) {
                requestClosingReply(signal)
            } else {
                responseWatchdog.onUserTurnEnded()
                userReplyAwaited = true
            }
        }
    })

    session.on(voice.AgentSessionEventTypes.ConversationItemAdded, (event) => {
        if (event.item.type === 'message' && event.item.role === 'assistant' && event.item.textContent) {
            const text = event.item.textContent
            tracker.onAgentText(text)
            realtimeHealth.onHealthy()
            responseWatchdog.onAgentActivity()
            userReplyAwaited = false

            const repetition = repetitionGuard.check(text)
            if (repetition.repeated) {
                nudger.nudge('repetition')
            } else if (extractQuestions(text).some((question) => questionGuard.check(question).repeated)) {
                nudger.nudge('question_variety')
            }

            agentTurnCount += 1
            if (pendingClosingAttempt !== null && closingContextAttempt === pendingClosingAttempt) {
                pendingClosingAttempt = null
            }
            const elapsedMs = Date.now() - startedAtMs
            const pacing = pacingTracker.check(elapsedMs)
            if (pacing.changed && !interview) {
                const trigger = pacingPhaseToNudge(pacing.phase)
                if (trigger !== null) {
                    nudger.nudge(trigger)
                }
            }

            // The end_call tool is the primary path; this heuristic only covers the
            // case where the model says goodbye without calling it. Gated on the same
            // hard floor as commitHangup and nothing else - no turn-count minimum either: a
            // agent that walks out over an insult says goodbye a few turns in, and without
            // this it stays on the line until the user speaks again.
            const markerSeen = /\[END_CALL(?:\s*:\s*\w+\s*)?\]/i.test(text)
            const elapsedSeconds = elapsedMs / 1000
            if (
                !markerSeen &&
                looksLikeFarewell(text, sessionConfig.locale) &&
                elapsedSeconds >= HARD_FLOOR_SECONDS
            ) {
                scheduleFarewellHangup()
            }
        }
    })

    session.on(voice.AgentSessionEventTypes.UserStateChanged, (event) => {
        lastLineActivityAtMs = Date.now()
        lastLineEvent = 'other'
        if (event.newState === 'speaking') {
            userSpeaking = true
            markLineSpeech()
            // Not a silence reset: Gemini reports input speech the moment a stage-direction
            // text is sent, so the silence prompt itself would cancel and restart the count.
            tracker.markSpeechStart('user')
        } else {
            userSpeaking = false
            tracker.markSpeechEnd('user')
        }
        responseWatchdog.onUserSpeaking(userSpeaking)
        publisher.state({
            user: event.newState === 'speaking' ? 'speaking' : 'silent',
        })
    })

    const interruptSpeechWhilePaused = (reason: string): void => {
        log.info('agent speech during a pause, interrupting', { session_id: sessionId, reason })
        try {
            session.interrupt()
        } catch (err: unknown) {
            log.warn('interrupt during a pause failed', {
                session_id: sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        }
    }

    session.on(voice.AgentSessionEventTypes.SpeechCreated, (event) => {
        if (interruptSpeechCreatedWhilePaused(callClock.isPaused(), event.speechHandle)) {
            interruptSpeechWhilePaused('speech_created')
        }
    })

    session.on(voice.AgentSessionEventTypes.AgentStateChanged, (event) => {
        phoneFirstLine?.onAgentState(event.newState)
        if (event.newState === 'speaking') {
            phoneTiming?.mark('first_agent_audio')
        }
        if (mustSilenceWhilePaused(callClock.isPaused(), event.newState)) {
            interruptSpeechWhilePaused(event.newState)
        }
        const activity = mapAgentState(event.newState)
        lastLineActivityAtMs = Date.now()
        lastLineEvent = activity === 'listening' ? 'agent_idle' : 'other'
        promptSpeechController.onAgentState(event.newState)
        agentThinking = activity === 'thinking'
        responseWatchdog.onAgentSpeaking(activity === 'speaking')
        if (activity === 'speaking') {
            agentSpeaking = true
            markLineSpeech()
            tracker.markSpeechStart('agent')
            realtimeHealth.onHealthy()
            responseWatchdog.onAgentActivity()
            userReplyAwaited = false
        } else {
            agentSpeaking = false
            tracker.markSpeechEnd('agent')
        }
        if (event.oldState === 'speaking' && event.newState === 'listening' && !userSpeaking) {
            silence?.armAfterAgentTurn()
        }
        publisher.state({ agent: activity })
    })

    const handlePauseChanged = (paused: boolean): void => {
        if (paused === callClock.isPaused()) {
            return
        }
        realtime.setInputMuted(paused)
        if (paused) {
            callClock.pause()
            responseWatchdog.setPaused(true)
            userReplyAwaited = false
            clearUserEndTimer()
            clearFarewellTimer()
            const silencePromptCancelled = silenceRunner?.cancel() ?? false
            const interrupted = interruptPromptedSpeeches([
                silentNudgeReply,
                userEndNudgeReply,
                closingSpeech,
                silenceHintSpeech,
            ])
            log.info('call paused, spontaneous speech stopped', {
                session_id: sessionId,
                silence_prompt_cancelled: silencePromptCancelled,
                interrupted,
            })
            return
        }
        callClock.resume()
        responseWatchdog.setPaused(false)
        userReplyAwaited = false
        lastLineActivityAtMs = Date.now()
        lastLineEvent = 'other'
        silence?.restartAfterPause()
        silenceHint?.onSpeech()
        log.info('call resumed, silence count restarts', { session_id: sessionId, attempts: silence?.attempts ?? 0 })
    }

    const nudgeSilentModel = (): void => {
        if (
            hangupCommitted ||
            callClock.isPaused() ||
            userSpeaking ||
            agentSpeaking ||
            silentNudgeReply !== null
        ) {
            return
        }
        // Gemini can open a reply and then never send its audio. That stalled speech holds the
        // speech queue, so a nudge queued behind it would never play either: drop it first.
        const dropStalledReply = realtime.provider === 'gemini' && agentThinking
        log.warn('no realtime response after the other person turn, nudging the model', {
            session_id: sessionId,
            drop_stalled_reply: dropStalledReply,
        })
        if (dropStalledReply) {
            try {
                void session.interrupt()
            } catch (err: unknown) {
                log.warn('stalled reply interruption failed', {
                    session_id: sessionId,
                    error: err instanceof Error ? err.message : String(err),
                })
            }
        }
        try {
            // Tools stay available here, unlike the false-interruption recovery below: the
            // natural way out of a stalled, going-nowhere exchange may be for the agent to
            // say goodbye and hang up itself, and end_call is the only tool it needs for that.
            const handle = promptSpeech(
                resolvePrompt(
                    'silentResponse',
                    interview ? INTERVIEW_SILENT_RESPONSE_NUDGE_INSTRUCTION : SILENT_RESPONSE_NUDGE_INSTRUCTION,
                    promptContext,
                ),
            )
            silentNudgeReply = handle
            void handle
                .waitForPlayout()
                .catch(() => undefined)
                .then(() => {
                    if (silentNudgeReply === handle) {
                        silentNudgeReply = null
                    }
                })
        } catch (err: unknown) {
            silentNudgeReply = null
            log.warn('silent response nudge failed', {
                session_id: sessionId,
                error: err instanceof Error ? err.message : String(err),
            })
        }
    }

    // Cutting the room the moment the session is declared dead can chop off audio that is
    // still playing - the nudge above may have landed a real reply just before the deadline.
    // Wait for the agent to actually go quiet first, same as every other hangup path; the
    // cap keeps a stuck "speaking" state from holding a genuinely dead session open forever.
    const unrecoverableEnd = createUnrecoverableEnd({
        sessionId,
        isHangupCommitted: () => hangupCommitted,
        commitHangup: () => {
            hangupCommitted = true
        },
        isAgentSpeaking: () => agentSpeaking,
        endSession: (reason) => {
            control.endSession(reason)
        },
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        pollMs: HANGUP_SILENCE_POLL_MS,
        maxWaitMs: HANGUP_SILENCE_MAX_WAIT_MS,
    })
    const endOnUnrecoverableError = (reason: UnrecoverableReason): void => {
        void unrecoverableEnd.end(reason)
    }

    session.on(voice.AgentSessionEventTypes.Error, (event) => {
        const payload = event.error
        const nested =
            typeof payload === 'object' && payload !== null && 'error' in payload
                ? payload.error
                : payload
        log.error('session error', {
            session_id: sessionId,
            error: nested instanceof Error ? nested.message : String(nested),
            label:
                typeof payload === 'object' && payload !== null && 'label' in payload
                    ? String(payload.label)
                    : 'unknown',
        })
        const decision = realtimeHealth.onError()
        if (decision.kind === 'recovering') {
            log.warn('realtime error tolerated, waiting for the provider to recover', {
                session_id: sessionId,
                attempt: decision.attempt,
            })
            publisher.state({ agent: 'connecting' })
            return
        }
        endOnUnrecoverableError(decision.reason)
    })

    session.on(voice.AgentSessionEventTypes.Close, (event) => {
        log.info('session closed', { session_id: sessionId, reason: String(event.reason) })
        if (
            event.reason !== 'error' ||
            hangupCommitted ||
            lifecycle.ended ||
            lifecycle.isDetached
        ) {
            return
        }
        hangupCommitted = true
        clearUserEndTimer()
        log.error('realtime session closed with an error, ending the call', { session_id: sessionId })
        control.endSession('error')
    })

    session.on(voice.AgentSessionEventTypes.AgentFalseInterruption, (event) => {
        log.warn('agent false interruption', {
            session_id: sessionId,
            resumed: event.resumed,
        })
        // Native Gemini output cannot always be paused and resumed by LiveKit. Its transcript
        // may already have reached the UI while the audio has been discarded. A false
        // interruption means there was no real user turn, so make the missed reply audible
        // instead of leaving the caller with silent text.
        if (
            realtime.provider !== 'gemini' ||
            !realtime.canGenerateReply ||
            hangupCommitted ||
            event.resumed ||
            callClock.isPaused() ||
            geminiInterruptedReplyRecovery ||
            userSpeaking ||
            closingSpeech !== null
        ) {
            return
        }
        geminiInterruptedReplyRecovery = true
        const recovery = session.generateReply({
            instructions: resolvePrompt('interruptedReply', GEMINI_INTERRUPTED_REPLY_INSTRUCTION, promptContext),
            allowInterruptions: false,
            toolChoice: 'none',
        })
        void recovery
            .waitForPlayout()
            .catch(() => undefined)
            .finally(() => {
                geminiInterruptedReplyRecovery = false
            })
    })

    let realtimeRecoveryTimer: ReturnType<typeof setInterval> | null = null
    let presence!: Pick<UserPresence, 'waiting' | 'stop'>
    let presenceAttached = false
    const clearRealtimeRecoveryTimer = (): void => {
        if (realtimeRecoveryTimer !== null) {
            clearInterval(realtimeRecoveryTimer)
            realtimeRecoveryTimer = null
        }
    }

    const stopCallResources = (): void => {
        silence?.disarm()
        clearFarewellTimer()
        clearUserEndTimer()
        clearRealtimeRecoveryTimer()
        if (presenceAttached) {
            presence.stop()
        }
        control.clearDurationTimer()
        phoneFirstLine?.dispose()
    }
    const registerShutdown = (endReason: VoiceEndReason): void => {
        registerShutdownRuntime({
            ctx,
            config,
            sessionId,
            endReason,
            disposeGreeting: disposeGreetingListener,
            stopResources: stopCallResources,
            isEnded: () => lifecycle.ended,
            isDetached: () => lifecycle.isDetached,
            markEnded: lifecycle.markEnded,
            publishEnded: (reason) => publisher.ended(reason),
            reportUsage: reportUsageIfAny,
            waitForEndReport: () => control.waitForEndReport(),
            ...(phoneCall ? { timeoutMs: PHONE_END_REPORT_WAIT_MS } : {}),
        })
    }
    const attachPhoneHangup = (): void => {
        presence = attachCalleeHangup({
            room: ctx.room,
            channel,
            sessionId,
            onHangup: () => {
                control.endSession('user_hangup')
            },
        })
        presenceAttached = true
        registerShutdown('user_hangup')
    }
    if (phoneCall && !prewarm) {
        attachPhoneHangup()
    }
    // Answer time, not pre-warm time, is when the call starts: the hard floor, the closing clock
    // and the interim transcript anchor all count from here.
    const restartCallClock = (): void => {
        startedAtMs = Date.now()
        callClock = new CallClock(startedAtMs, () => Date.now())
        publisher.markMediaStart()
    }
    const closeUnansweredSession = async (): Promise<void> => {
        log.info('call was not answered, closing the pre-warmed realtime session', { session_id: sessionId })
        await Promise.race([
            session.close().catch((err: unknown) => {
                log.warn('pre-warmed realtime session close failed', {
                    session_id: sessionId,
                    error: err instanceof Error ? err.message : String(err),
                })
            }),
            new Promise<void>((resolve) => setTimeout(resolve, PHONE_HANGUP_TIMEOUT_MS)),
        ])
    }

    await startCallOrEnd({
        sessionId,
        endWithError: () => {
            control.endSession('error')
        },
        stopResources: () => {
            stopCallResources()
            disposeGreetingListener()
        },
        start: async () => {
            let callActive: Promise<boolean> | null = null
            if (prewarm) {
                // Nothing from the line - ringback, early media - reaches the model before the
                // first line is spoken; startPhoneFirstLine opens the input afterwards.
                session.input.setAudioEnabled(false)
                await ctx.connect()
                callActive = startPhoneCallOrStop({
                    ctx,
                    config,
                    sessionId,
                    channel,
                    direction: sessionConfig.direction,
                    onActive: markCallActive,
                }).catch(
                    (err: unknown) => {
                        log.error('phone call start failed during pre-warm', {
                            session_id: sessionId,
                            error: err instanceof Error ? err.message : String(err),
                        })
                        ctx.shutdown('call_not_active')
                        return false
                    },
                )
            }
            await session.start({
                agent,
                room: ctx.room,
                // A page reload leaves the room and re-joins under the same identity. The runtime's
                // default reads that leave as the end of the call and closes the session, which turned
                // every refresh into a dead call; the absence window below decides that instead.
                inputOptions: {
                    ...USER_RELOAD_INPUT_OPTIONS,
                    // Only the callee's SIP leg is the other side of a phone call.
                    ...(phoneCall ? { participantKinds: [ParticipantKind.SIP] } : {}),
                },
            })
            await ctx.connect()
            phoneTiming?.mark('realtime_ready')
            if (callActive !== null) {
                if (!(await callActive)) {
                    await closeUnansweredSession()
                    return
                }
                restartCallClock()
                attachPhoneHangup()
            }
            control.attach()

            realtimeRecoveryTimer = setInterval(() => {
                const decision = realtimeHealth.checkRecovery()
                if (decision !== null && decision.kind === 'fatal') {
                    endOnUnrecoverableError(decision.reason)
                    return
                }
                const watchdogDecision = responseWatchdog.check()
                if (watchdogDecision.kind === 'nudge') {
                    nudgeSilentModel()
                } else if (watchdogDecision.kind === 'fatal') {
                    endOnUnrecoverableError('recovery_timeout')
                }
            }, REALTIME_RECOVERY_CHECK_INTERVAL_MS)

            if (!phoneCall) {
                presence = attachUserPresence({
                    room: ctx.room,
                    sessionId,
                    absenceGraceSeconds: sessionConfig.absenceGraceSeconds,
                    channel,
                    onAbsent: () => {
                        // Раніше тут дзвінок завершувався. Тепер розмова лишається живою до свого
                        // дедлайну - співрозмовник має шанс повернутись і договорити.
                        control.detachSession()
                    },
                })
                presenceAttached = true
            }
            if (!interview) {
                control.setPacingTimer(startPacingChecks({ tracker: pacingTracker, nudger, startedAtMs }))
            }
            const endIfClosedByServer = createServerDeadlineProbe({
                config,
                sessionId,
                isPastEndBy: (elapsedSeconds) => closing.isPastEndBy(elapsedSeconds),
                isHangupCommitted: () => hangupCommitted,
                commitHangup: () => {
                    hangupCommitted = true
                },
                clearUserEndTimer,
                endAfterFarewell: () => endAfterFarewell('timeout', 'timeout'),
            })
            const closingTimer = setInterval(() => {
                void silenceRunner?.tick()
                tickSilenceHint()
                if (callClock.isPaused()) {
                    return
                }
                const elapsedSeconds = callClock.elapsedSeconds()
                endIfClosedByServer(elapsedSeconds)
                const action = closing.check(elapsedSeconds)
                const spokenOnlyClosing = !supportsContextOnlyInstructions(realtime.provider) && realtime.canGenerateReply
                if (spokenOnlyClosing) {
                    if (!finalClosingPushDone && pendingClosingAttempt === null && closing.isPastEndBy(elapsedSeconds)) {
                        pendingClosingAttempt = FINAL_WRAP_UP_ATTEMPT
                    }
                } else if (action.kind === 'wrap_up') {
                    pendingClosingAttempt = action.attempt
                }
                if (pendingClosingAttempt !== null && pushClosing(pendingClosingAttempt)) {
                    pendingClosingAttempt = null
                    if (spokenOnlyClosing) {
                        finalClosingPushDone = true
                    }
                }
            }, CLOSING_CHECK_INTERVAL_MS)
            control.setClosingTimer(closingTimer)

            // Zero of the transcript clock: only after the server has received
            // "started" and kicked off egress. Rebasing later by the first spoken turn
            // confused dead air before anyone talks with recording lead-in and made every
            // timecode land ~1s ahead of the audio in the player.
            const startedReport = reportSessionStarted(config, sessionId, publisher, {
                shouldContinue: () => !lifecycle.ended && !lifecycle.isDetached && !callClock.isPaused(),
            })
            if (phoneCall) {
                // The callee is already on the line: the first line goes out in parallel with
                // "started" instead of waiting for egress to spin up.
                void startedReport
                    .then(() => {
                        phoneTiming?.mark('started_reported')
                    })
                    .catch((err: unknown) => {
                        log.warn('started report failed', {
                            session_id: sessionId,
                            error: err instanceof Error ? err.message : String(err),
                        })
                    })
            } else {
                await startedReport
            }

            // Дублює те, що сервер уже зробив, видаючи токен. Так і задумано: MarkReturned
            // ідемпотентний, а дві незалежні точки страхують одна одну, якщо котрась не доїде.
            if (!phoneCall && sessionConfig.isResume) {
                reportUserReturned(config, sessionId)
            }

            if (inbound && sessionConfig.greetingMode === 'user_first') {
                session.input.setAudioEnabled(true)
            } else if (phoneCall && holdsFirstLine) {
                phoneFirstLine = startPhoneFirstLine({
                    sessionId,
                    request: () => requestPhoneOpening(promptSpeech, promptContext, sessionConfig.direction),
                    setInputEnabled: (enabled) => {
                        session.input.setAudioEnabled(enabled)
                    },
                    onRequested: () => {
                        phoneTiming?.mark('first_line_requested')
                    },
                })
            } else if (phoneCall) {
                if (prewarm) {
                    session.input.setAudioEnabled(true)
                }
                // GPT-Live owns turn-taking itself: it is directed to open the call at once and
                // decides on its own whether a caller who has already spoken gets a greeting.
                phoneTiming?.mark('first_line_requested')
                startAgentFirstGreeting({
                    session,
                    sessionId,
                    provider: realtime.provider,
                    promptSpeech,
                    directSpeech: promptSpeechController.direct,
                    promptContext,
                    waitForListener: () => Promise.resolve(),
                    hasUserSpoken: userHasSpoken,
                    settleMs: 0,
                    retryDelayMs: PHONE_FIRST_LINE_RETRY_MS,
                })
            } else if (sessionConfig.isResume) {
                // Та сама причина, що й у привітання: репліка, вимовлена до того, як браузер
                // підписався на трек, іде в порожнечу - людина бачить екран дзвінка, де агент
                // мовчить, хоча агент "уже сказав".
                startResumeGreeting({
                    sessionId,
                    waitForListener: waitForGreetingListener,
                    greet: deliverResumeReaction,
                })
            }

            if (!phoneCall && sessionConfig.greetingMode === 'agent_first' && !sessionConfig.isResume) {
                startAgentFirstGreeting({
                    session,
                    sessionId,
                    provider: realtime.provider,
                    promptSpeech,
                    directSpeech: promptSpeechController.direct,
                    promptContext,
                    waitForListener: waitForGreetingListener,
                    hasUserSpoken: userHasSpoken,
                })
            }

            if (!phoneCall) {
                registerShutdown('agent_hangup')
            }
        },
    })
}
