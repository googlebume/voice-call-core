import * as types from "@google/genai";
import {
  ActivityHandling,
  GoogleGenAI,
  Modality
} from "@google/genai";
import {
  APIConnectionError,
  APIStatusError,
  AudioByteStream,
  DEFAULT_API_CONNECT_OPTIONS,
  Event,
  Future,
  Queue,
  Task,
  cancelAndWait,
  delay,
  llm,
  log,
  normalizeLanguage,
  shortuuid,
  stream
} from "@livekit/agents";
import { Mutex } from "@livekit/mutex";
import { AudioFrame, AudioResampler } from "@livekit/rtc-node";
import {} from "../tools.js";
import { toToolsConfig, withDefaultApiVersion } from "../utils.js";
const INPUT_AUDIO_SAMPLE_RATE = 16e3;
const INPUT_AUDIO_CHANNELS = 1;
const OUTPUT_AUDIO_SAMPLE_RATE = 24e3;
const OUTPUT_AUDIO_CHANNELS = 1;
const LK_GOOGLE_DEBUG = Number(process.env.LK_GOOGLE_DEBUG ?? 0);
const WS_CLOSE_NORMAL = 1e3;
const WS_CLOSE_CONTEXT_EXHAUSTED = 1007;
const GO_AWAY_RESTART_MARGIN_MS = 1e4;
const GO_AWAY_RESTART_WINDOW_MS = 3e4;
const GO_AWAY_IDLE_POLL_MS = 250;
const DEFAULT_GEMINI_API_VERSION = "v1beta";
function goAwayTimeLeftMs(timeLeft) {
  const seconds = Number.parseFloat((timeLeft ?? "").replace(/s$/, ""));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1e3 : 0;
}
const KNOWN_VERTEXAI_MODELS = /* @__PURE__ */ new Set(["gemini-3.8-live", "gemini-live-2.5-flash-native-audio"]);
const KNOWN_GEMINI_API_MODELS = /* @__PURE__ */ new Set([
  "gemini-3.8-live",
  "gemini-3.8-live-extended-thinking",
  "gemini-4-live",
  "gemini-3.1-flash-live-preview",
  "gemini-2.5-flash-native-audio-preview-12-2025"
]);
const MODELS_WITHOUT_REPLY_PLACEHOLDER = ["3.1", "3.8", "gemini-4-live"];
const MODELS_DEFAULT_NON_BLOCKING = ["3.8", "gemini-4-live"];
const MODELS_WITH_CONTEXT_UPDATE = ["gemini-4-live"];
function needsReplyPlaceholder(model) {
  return !MODELS_WITHOUT_REPLY_PLACEHOLDER.some((tag) => model.includes(tag));
}
function supportsContextUpdate(model, vertexai) {
  return MODELS_WITH_CONTEXT_UPDATE.some((tag) => model.includes(tag)) || vertexai && model.includes("3.8");
}
function defaultToolBehavior(model) {
  return MODELS_DEFAULT_NON_BLOCKING.some((tag) => model.includes(tag)) ? types.Behavior.NON_BLOCKING : void 0;
}
function replyTurns(model, instructions) {
  const placeholder = needsReplyPlaceholder(model);
  const turns = [];
  if (instructions !== void 0) {
    if (placeholder) {
      turns.push({ parts: [{ text: instructions }], role: "model" });
    } else {
      turns.push({
        parts: [{ text: `<instructions>
${instructions}
</instructions>` }],
        role: "user"
      });
    }
  }
  if (placeholder) {
    turns.push({ parts: [{ text: "." }], role: "user" });
  }
  return turns;
}
function toClientContentParams({
  turns,
  turnComplete
}) {
  return {
    ...turns && turns.length > 0 ? { turns } : {},
    turnComplete: turnComplete ?? true
  };
}
function warnModelAPIMismatch(model, vertexai) {
  const modelName = model.replace(
    /^(?:google\/|(?:(?:projects\/[^/]+\/locations\/[^/]+\/)?publishers\/google\/)?models\/)/,
    ""
  );
  if (vertexai && KNOWN_GEMINI_API_MODELS.has(modelName) && !KNOWN_VERTEXAI_MODELS.has(modelName)) {
    log().warn(
      { model },
      "model may not be available on Vertex AI; check the model name or set vertexai=false"
    );
  }
  if (!vertexai && KNOWN_VERTEXAI_MODELS.has(modelName) && !KNOWN_GEMINI_API_MODELS.has(modelName)) {
    log().warn(
      { model },
      "model may not be available on the Gemini API; check the model name or set vertexai=true"
    );
  }
}
function warnVertexSchedulingUnsupported() {
  log().warn(
    "toolResponseScheduling is not supported by Vertex AI and will be ignored; tool responses use the default scheduling there"
  );
}
const DEFAULT_IMAGE_ENCODE_OPTIONS = {
  format: "JPEG",
  quality: 75,
  resizeOptions: {
    width: 1024,
    height: 1024,
    strategy: "scale_aspect_fit"
  }
};
class RealtimeModel extends llm.RealtimeModel {
  #logger = log();
  /** @internal */
  _options;
  #sessions = /* @__PURE__ */ new Set();
  get model() {
    return this._options.model;
  }
  get provider() {
    return this._options.vertexai ? "Vertex AI" : "Gemini";
  }
  label() {
    return "google.RealtimeModel";
  }
  constructor(options = {}) {
    var _a, _b, _c, _d;
    const inputAudioTranscription = options.inputAudioTranscription === void 0 ? {} : options.inputAudioTranscription;
    const outputAudioTranscription = options.outputAudioTranscription === void 0 ? {} : options.outputAudioTranscription;
    let serverTurnDetection = true;
    if ((_b = (_a = options.realtimeInputConfig) == null ? void 0 : _a.automaticActivityDetection) == null ? void 0 : _b.disabled) {
      serverTurnDetection = false;
    }
    const apiKey = options.apiKey || process.env.GOOGLE_API_KEY;
    const project = options.project || process.env.GOOGLE_CLOUD_PROJECT;
    const location = options.location || process.env.GOOGLE_CLOUD_LOCATION || "us-central1";
    const vertexai = options.vertexai ?? (process.env.GOOGLE_GENAI_USE_VERTEXAI === "true" || process.env.GOOGLE_GENAI_USE_VERTEXAI === "1");
    if (vertexai && options.toolResponseScheduling !== void 0) {
      warnVertexSchedulingUnsupported();
    }
    const defaultModel = vertexai ? "gemini-live-2.5-flash-native-audio" : "gemini-2.5-flash-native-audio-preview-12-2025";
    const model = options.model || defaultModel;
    warnModelAPIMismatch(model, vertexai);
    if (!vertexai && model.replace(/^models\//, "") === "gemini-3.8-live" && ((_c = options.thinkingConfig) == null ? void 0 : _c.thinkingLevel) !== void 0) {
      throw new Error(
        `Model '${model}' does not support thinkingLevel on the Gemini API. Omit thinkingLevel or use 'gemini-3.8-live-extended-thinking'.`
      );
    }
    super({
      messageTruncation: false,
      turnDetection: serverTurnDetection,
      userTranscription: inputAudioTranscription !== null,
      autoToolReplyGeneration: true,
      audioOutput: ((_d = options.modalities) == null ? void 0 : _d.includes(Modality.AUDIO)) ?? true,
      manualFunctionCalls: false,
      midSessionChatCtxUpdate: true,
      midSessionInstructionsUpdate: true,
      midSessionToolsUpdate: supportsContextUpdate(model, vertexai),
      perResponseToolChoice: false
    });
    this._options = {
      model,
      apiKey,
      voice: options.voice || "Puck",
      language: options.language ? normalizeLanguage(options.language) : void 0,
      responseModalities: options.modalities || [Modality.AUDIO],
      vertexai,
      project,
      location,
      candidateCount: options.candidateCount || 1,
      temperature: options.temperature,
      maxOutputTokens: options.maxOutputTokens,
      topP: options.topP,
      topK: options.topK,
      presencePenalty: options.presencePenalty,
      frequencyPenalty: options.frequencyPenalty,
      instructions: options.instructions,
      inputAudioTranscription: inputAudioTranscription || void 0,
      outputAudioTranscription: outputAudioTranscription || void 0,
      imageEncodeOptions: options.imageEncodeOptions || DEFAULT_IMAGE_ENCODE_OPTIONS,
      connOptions: options.connOptions || DEFAULT_API_CONNECT_OPTIONS,
      httpOptions: options.httpOptions,
      mediaResolution: options.mediaResolution,
      enableAffectiveDialog: options.enableAffectiveDialog,
      proactivity: options.proactivity,
      realtimeInputConfig: options.realtimeInputConfig,
      contextWindowCompression: options.contextWindowCompression,
      apiVersion: options.apiVersion,
      geminiTools: options.geminiTools,
      thinkingConfig: options.thinkingConfig,
      toolBehavior: options.toolBehavior ?? defaultToolBehavior(model),
      toolResponseScheduling: options.toolResponseScheduling
    };
  }
  /**
   * Create a new realtime session
   */
  session(options) {
    const session = new RealtimeSession(this, options);
    this.#sessions.add(session);
    this.activeRealtimeSession = session;
    return session;
  }
  sendRealtimeText(text) {
    const session = this.activeRealtimeSession;
    if (session === undefined) {
      return false;
    }
    session.sendClientEvent({ type: "realtime_input", value: { text } });
    return true;
  }
  /**
   * Stop forwarding `updateOptions()` to a session. A session calls this when it closes or when
   * its connection loop ends.
   * @internal
   */
  _removeSession(session) {
    this.#sessions.delete(session);
  }
  /**
   * Update model options
   */
  updateOptions(options) {
    if (options.voice !== void 0) {
      this._options.voice = options.voice;
    }
    if (options.temperature !== void 0) {
      this._options.temperature = options.temperature;
    }
    if (options.toolBehavior !== void 0) {
      this._options.toolBehavior = options.toolBehavior;
    }
    if (options.toolResponseScheduling !== void 0) {
      this._options.toolResponseScheduling = options.toolResponseScheduling;
      if (this._options.vertexai && this.#sessions.size === 0) warnVertexSchedulingUnsupported();
    }
    for (const session of this.#sessions) {
      session.updateOptions(options);
    }
  }
  /**
   * Close the model and cleanup resources
   */
  async close() {
  }
}
class RealtimeSession extends llm.RealtimeSession {
  _tools = llm.ToolContext.empty();
  _chatCtx = llm.ChatContext.empty();
  options;
  messageChannel = new Queue();
  inputResampler;
  inputResamplerInputRate;
  instructions;
  currentGeneration;
  bstream;
  // Google-specific properties
  activeSession;
  _sessionId;
  sessionShouldClose = new Event();
  responseCreatedFutures = {};
  pendingGenerationFut;
  sessionResumptionHandle;
  resumptionChatCtx;
  contextUpdated = false;
  freshSessionNeeded = false;
  inUserActivity = false;
  sessionLock = new Mutex();
  numRetries = 0;
  hasReceivedAudioInput = false;
  pendingInterruptText = false;
  earlyCompletionPending = false;
  serverVoiceActivity = false;
  serverUserSpeaking = false;
  pendingToolCallIds = /* @__PURE__ */ new Set();
  // A blocking tool result went out and Gemini has not started its reply yet.
  awaitingToolReply = false;
  syntheticCallIds = /* @__PURE__ */ new Set();
  toolCallStatuses = /* @__PURE__ */ new Map();
  toolResponseCallIds = /* @__PURE__ */ new WeakMap();
  generationPendingTurnComplete;
  client;
  #task;
  #logger = log();
  #closed = false;
  // A session failure, rethrown by the main loop so it uses the connection retry budget.
  #sessionError;
  constructor(realtimeModel, sessionOptions) {
    var _a;
    super(realtimeModel);
    this.options = { ...realtimeModel._options };
    if ((sessionOptions == null ? void 0 : sessionOptions.instructions) !== void 0) {
      this.options.instructions = sessionOptions.instructions;
    }
    if ((sessionOptions == null ? void 0 : sessionOptions.tools) !== void 0) {
      this._tools = sessionOptions.tools.copy();
    }
    if ((sessionOptions == null ? void 0 : sessionOptions.chatCtx) !== void 0) {
      this._chatCtx = sessionOptions.chatCtx.copy();
    }
    this.bstream = new AudioByteStream(
      INPUT_AUDIO_SAMPLE_RATE,
      INPUT_AUDIO_CHANNELS,
      INPUT_AUDIO_SAMPLE_RATE / 20
    );
    const { apiKey, project, location, vertexai, enableAffectiveDialog, proactivity } = this.options;
    const httpOptions = {
      ...this.options.httpOptions,
      timeout: ((_a = this.options.httpOptions) == null ? void 0 : _a.timeout) ?? this.options.connOptions.timeoutMs
    };
    const apiVersion = this.options.apiVersion ? this.options.apiVersion : enableAffectiveDialog || proactivity ? "v1alpha" : httpOptions.apiVersion;
    if (apiVersion) {
      httpOptions.apiVersion = apiVersion;
    } else if (!vertexai) {
      const envVersion = process.env.GOOGLE_GENAI_API_VERSION;
      httpOptions.apiVersion = envVersion === "beta" ? DEFAULT_GEMINI_API_VERSION : envVersion;
      if (!httpOptions.apiVersion) httpOptions.apiVersion = DEFAULT_GEMINI_API_VERSION;
    }
    const clientOptions = vertexai ? {
      vertexai: true,
      project,
      location,
      httpOptions
    } : {
      apiKey,
      httpOptions
    };
    this.client = new GoogleGenAI(vertexai ? withDefaultApiVersion(clientOptions) : clientOptions);
    this.#task = this.#mainTask().finally(() => realtimeModel._removeSession(this));
  }
  /** The ID of the current Gemini Live connection. */
  get sessionId() {
    return this._sessionId;
  }
  async closeActiveSession() {
    const unlock = await this.sessionLock.lock();
    if (this.activeSession) {
      try {
        await this.activeSession.close();
      } catch (error) {
        this.#logger.warn({ error }, "error closing Gemini session");
      } finally {
        this.activeSession = void 0;
      }
      this.markCurrentGenerationDone();
    }
    this.earlyCompletionPending = false;
    this.pendingInterruptText = false;
    this.serverUserSpeaking = false;
    this.pendingToolCallIds.clear();
    this.awaitingToolReply = false;
    this.syntheticCallIds.clear();
    this.toolCallStatuses.clear();
    if (this.generationPendingTurnComplete) {
      this.markCurrentGenerationDone(false, this.generationPendingTurnComplete);
      this.generationPendingTurnComplete = void 0;
    }
    unlock();
  }
  markRestartNeeded(onError = false) {
    if (!this.sessionShouldClose.isSet) {
      this.sessionShouldClose.set();
      this.messageChannel = new Queue();
    }
    if (!onError) this.freshSessionNeeded = true;
  }
  isNonBlockingToolBehavior() {
    return this.options.toolBehavior === types.Behavior.NON_BLOCKING;
  }
  shouldBlockRealtimeInputForPendingTools() {
    return this.pendingToolCallIds.size > 0 && !this.isNonBlockingToolBehavior();
  }
  getToolResultsForRealtime(ctx, vertexai) {
    const toolResponses = [];
    const supportsSilentScheduling = !vertexai && this.options.toolBehavior === types.Behavior.NON_BLOCKING;
    for (const item of ctx.items) {
      if (item.type === "function_call_output") {
        const response = {
          // gemini-3.8-live on Vertex AI drops BLOCKING responses without an id
          id: this.syntheticCallIds.has(item.callId) ? void 0 : item.callId,
          name: item.name,
          response: item.isError ? { error: item.output } : { output: item.output }
        };
        const scheduling = supportsSilentScheduling && !item.replyRequired ? types.FunctionResponseScheduling.SILENT : this.options.toolResponseScheduling;
        if (!vertexai && scheduling !== void 0) {
          response.scheduling = scheduling;
        }
        this.toolResponseCallIds.set(response, item.callId);
        const status = this.toolCallStatuses.get(item.callId);
        if (status == null ? void 0 : status.willContinueSent) {
          response.willContinue = false;
          status.status = "completed";
          this.toolCallStatuses.set(item.callId, status);
        }
        toolResponses.push(response);
      }
    }
    return toolResponses.length > 0 ? { functionResponses: toolResponses } : void 0;
  }
  updateOptions(options) {
    let shouldRestart = false;
    if (options.voice !== void 0 && this.options.voice !== options.voice) {
      this.options.voice = options.voice;
      shouldRestart = true;
    }
    if (options.temperature !== void 0 && this.options.temperature !== options.temperature) {
      this.options.temperature = options.temperature;
      shouldRestart = true;
    }
    if (options.toolBehavior !== void 0 && this.options.toolBehavior !== options.toolBehavior) {
      this.options.toolBehavior = options.toolBehavior;
      shouldRestart = true;
    }
    if (options.toolResponseScheduling !== void 0 && this.options.toolResponseScheduling !== options.toolResponseScheduling) {
      this.options.toolResponseScheduling = options.toolResponseScheduling;
      if (this.options.vertexai) warnVertexSchedulingUnsupported();
    }
    if (options.toolChoice !== void 0) {
      this.#logger.warn("toolChoice is not supported by the Google Realtime API");
    }
    if (shouldRestart) {
      this.markRestartNeeded();
    }
  }
  async updateInstructions(instructions) {
    if (this.options.instructions !== void 0 && this.options.instructions === instructions) {
      return;
    }
    this.options.instructions = instructions;
    const unlock = await this.sessionLock.lock();
    try {
      if (!this.activeSession) {
        this.markRestartNeeded();
        return;
      }
    } finally {
      unlock();
    }
    if (!this.realtimeModel.capabilities.midSessionInstructionsUpdate) {
      return;
    }
    if (supportsContextUpdate(this.options.model, this.options.vertexai)) {
      this.#logger.debug("updating instructions mid-session via context_update");
      this.contextUpdated = true;
      this.sendClientEvent({
        type: "context_update",
        value: { systemInstruction: { parts: [{ text: instructions }] } }
      });
      return;
    }
    this.#logger.debug("updating instructions mid-session");
    this.sendClientEvent({
      type: "content",
      value: {
        turns: [
          {
            parts: [{ text: instructions }],
            // On Vertex AI, role="system" replaces the session's system instruction. The Gemini
            // API rejects role="system" (and 3.1/3.8 reject an omitted role), so it keeps "model".
            role: this.options.vertexai ? "system" : "model"
          }
        ],
        turnComplete: false
      }
    });
  }
  async updateChatCtx(chatCtx) {
    const unlock = await this.sessionLock.lock();
    try {
      if (!this.activeSession) {
        this._chatCtx = chatCtx.copy();
        return;
      }
    } finally {
      unlock();
    }
    const diffOps = llm.computeChatCtxDiff(this._chatCtx, chatCtx);
    if (diffOps.toRemove.length > 0) {
      this.#logger.warn("Gemini Live does not support removing messages");
    }
    const appendCtx = llm.ChatContext.empty();
    for (const [, itemId] of diffOps.toCreate) {
      const item = chatCtx.getById(itemId);
      if (item) {
        appendCtx.items.push(item);
      }
    }
    if (appendCtx.items.length > 0) {
      const supportsSilentScheduling = !this.options.vertexai && this.options.toolBehavior === types.Behavior.NON_BLOCKING;
      const silenced = appendCtx.items.filter(
        (item) => item.type === "function_call_output" && !item.replyRequired
      ).map((item) => item.name);
      if (!supportsSilentScheduling && silenced.length > 0) {
        this.#logger.warn(
          { functions: silenced },
          "a tool result wants no reply, but Gemini will answer it anyway; declare the tools NON_BLOCKING on the Gemini API to keep it silent. Sending it regardless, since an unanswered call blocks the session"
        );
      }
      const [turns] = await appendCtx.copy({
        excludeFunctionCall: true
      }).toProviderFormat("google", false);
      const toolResults = this.getToolResultsForRealtime(appendCtx, this.options.vertexai);
      if (turns.length > 0) {
        const shouldSendRealtimeText = this.pendingInterruptText;
        if (shouldSendRealtimeText) {
          for (const turn of turns) {
            if (turn.role !== "user") continue;
            const text = (turn.parts || []).map((part) => part.text).filter((value) => !!value).join("");
            if (text) {
              this.sendClientEvent({
                type: "realtime_input",
                value: { text }
              });
              this.pendingInterruptText = false;
            }
          }
        }
        if (this.realtimeModel.capabilities.midSessionChatCtxUpdate) {
          this.sendClientEvent({
            type: "content",
            value: {
              turns,
              turnComplete: false
            }
          });
        }
      }
      if (toolResults) {
        this.sendClientEvent({
          type: "tool_response",
          value: toolResults
        });
      }
    }
    this._chatCtx = chatCtx.copy();
  }
  async updateTools(tools) {
    if (this._tools.equals(tools)) {
      return;
    }
    const [previousTools] = toToolsConfig({
      toolCtx: this._tools,
      geminiTools: this.options.geminiTools,
      toolBehavior: this.options.toolBehavior,
      useParametersJsonSchema: false
    });
    this._tools = tools;
    if (!this.realtimeModel.capabilities.midSessionToolsUpdate) {
      this.markRestartNeeded();
      return;
    }
    const [updatedTools] = toToolsConfig({
      toolCtx: this._tools,
      geminiTools: this.options.geminiTools,
      toolBehavior: this.options.toolBehavior,
      useParametersJsonSchema: false
    });
    if ((previousTools == null ? void 0 : previousTools.some((tool) => tool.retrieval !== void 0)) || (updatedTools == null ? void 0 : updatedTools.some((tool) => tool.retrieval !== void 0))) {
      this.markRestartNeeded();
      return;
    }
    const unlock = await this.sessionLock.lock();
    try {
      if (!this.activeSession) {
        this.markRestartNeeded();
        return;
      }
    } finally {
      unlock();
    }
    this.#logger.debug("updating tools mid-session via context_update");
    this.contextUpdated = true;
    this.sendClientEvent({
      type: "context_update",
      value: { tools: { tools: updatedTools ?? [] } }
    });
  }
  get chatCtx() {
    return this._chatCtx.copy();
  }
  get tools() {
    return this._tools.copy();
  }
  get manualActivityDetection() {
    var _a, _b;
    return ((_b = (_a = this.options.realtimeInputConfig) == null ? void 0 : _a.automaticActivityDetection) == null ? void 0 : _b.disabled) ?? false;
  }
  pushAudio(frame) {
    if (this.shouldBlockRealtimeInputForPendingTools()) {
      return;
    }
    this.hasReceivedAudioInput = true;
    for (const f of this.resampleAudio(frame)) {
      for (const nf of this.bstream.write(f.data.buffer)) {
        const realtimeInput = {
          audio: {
            mimeType: "audio/pcm",
            data: Buffer.from(nf.data.buffer).toString("base64")
          }
        };
        this.sendClientEvent({
          type: "realtime_input",
          value: realtimeInput
        });
      }
    }
  }
  pushVideo(_) {
  }
  sendClientEvent(event) {
    this.messageChannel.put(event);
  }
  async generateReply(instructions, options = {}) {
    var _a, _b;
    if (options.tools !== void 0) {
      this.#logger.warn("per-response tools is not supported by Google Realtime API, ignoring");
    }
    if (!this.realtimeModel.capabilities.midSessionChatCtxUpdate && instructions !== void 0) {
      throw new Error(
        `generateReply with 'instructions' is not compatible with '${this.options.model}'`
      );
    }
    if (this.pendingGenerationFut && !this.pendingGenerationFut.done) {
      this.#logger.warn(
        "generateReply called while another generation is pending, cancelling previous"
      );
      const oldFut = this.pendingGenerationFut;
      this.pendingGenerationFut = void 0;
      oldFut.reject(new Error("Superseded by new generate_reply call"));
    }
    const fut = new Future();
    this.pendingGenerationFut = fut;
    const onAbort = () => {
      if (this.pendingGenerationFut !== fut) {
        return;
      }
      this.pendingGenerationFut = void 0;
      void this.interrupt();
      if (!fut.done) {
        fut.reject(new Error("generateReply aborted"));
      }
    };
    if ((_a = options.signal) == null ? void 0 : _a.aborted) {
      onAbort();
      return fut.await;
    }
    (_b = options.signal) == null ? void 0 : _b.addEventListener("abort", onAbort, { once: true });
    if (this.inUserActivity) {
      this.sendClientEvent({
        type: "realtime_input",
        value: {
          activityEnd: {}
        }
      });
      this.inUserActivity = false;
    }
    const turns = replyTurns(this.options.model, instructions);
    this.sendClientEvent({
      type: "content",
      value: {
        turns,
        turnComplete: true
      }
    });
    const timeoutHandle = setTimeout(() => {
      if (!fut.done) {
        fut.reject(new Error("generateReply timed out waiting for generation_created event."));
        if (this.pendingGenerationFut === fut) {
          this.pendingGenerationFut = void 0;
        }
      }
    }, 5e3);
    void fut.await.finally(() => {
      var _a2;
      clearTimeout(timeoutHandle);
      (_a2 = options.signal) == null ? void 0 : _a2.removeEventListener("abort", onAbort);
    }).catch(() => void 0);
    return fut.await;
  }
  startUserActivity() {
    if (!this.manualActivityDetection) {
      return;
    }
    if (this.shouldBlockRealtimeInputForPendingTools()) {
      return;
    }
    if (!this.inUserActivity) {
      this.inUserActivity = true;
      this.sendClientEvent({
        type: "realtime_input",
        value: {
          activityStart: {}
        }
      });
    }
  }
  generationHasOutput(gen) {
    return Boolean(gen.outputText) || gen._firstTokenTimestamp !== void 0;
  }
  async interrupt() {
    var _a;
    if (((_a = this.options.realtimeInputConfig) == null ? void 0 : _a.activityHandling) === ActivityHandling.NO_INTERRUPTION) {
      if (LK_GOOGLE_DEBUG) {
        this.#logger.debug("interrupt skipped (activityHandling = NO_INTERRUPTION)");
      }
      return;
    }
    if (this.currentGeneration && !this.currentGeneration._done) {
      this.pendingInterruptText = true;
      if (this.generationHasOutput(this.currentGeneration)) {
        this.earlyCompletionPending = true;
        this.markCurrentGenerationDone();
      } else {
        // Nothing of this reply reached the room: the server ended the person's turn too early
        // and they kept talking. Left open, the generation would swallow the reply to the rest
        // of their phrase, since nobody reads an interrupted generation.
        this.markCurrentGenerationDone();
        if (this.serverUserSpeaking) {
          this.handleInputSpeechStarted();
        }
      }
    }
    this.startUserActivity();
  }
  async truncate(_options) {
    this.#logger.warn("truncate is not supported by the Google Realtime API");
  }
  async close() {
    var _a;
    super.close();
    this.#closed = true;
    this.realtimeModel._removeSession(this);
    this.sessionShouldClose.set();
    (_a = this.inputResampler) == null ? void 0 : _a.close();
    await this.closeActiveSession();
    if (this.pendingGenerationFut && !this.pendingGenerationFut.done) {
      this.pendingGenerationFut.reject(new Error("Session closed"));
    }
    for (const fut of Object.values(this.responseCreatedFutures)) {
      if (!fut.done) {
        fut.reject(new Error("Session closed before response created"));
      }
    }
    this.responseCreatedFutures = {};
    if (this.currentGeneration) {
      this.markCurrentGenerationDone();
    }
  }
  async #mainTask() {
    var _a;
    const maxRetries = this.options.connOptions.maxRetry;
    while (!this.#closed) {
      await this.closeActiveSession();
      if (this.#closed) break;
      this.sessionShouldClose.clear();
      this.#sessionError = void 0;
      if (this.freshSessionNeeded) {
        this.freshSessionNeeded = false;
        this.contextUpdated = false;
        this.sessionResumptionHandle = void 0;
        this.resumptionChatCtx = void 0;
      }
      const connected = {};
      let config;
      try {
        config = this.buildConnectConfig();
        this.#logger.debug("connecting to Gemini Realtime API");
        const sessionOpened = new Event();
        const setupClosed = new Future();
        const connecting = this.client.live.connect({
          model: this.options.model,
          callbacks: {
            onopen: () => sessionOpened.set(),
            onmessage: (message) => {
              if (connected.session) {
                this.onReceiveMessage(connected.session, message);
              }
            },
            // onerror is called for network-level errors (connection refused, DNS failure, TLS errors).
            // Application-level errors (e.g., invalid model name) come through onclose with error codes.
            onerror: (error) => {
              this.#logger.error({ error }, "Gemini Live session failed");
              if (!connected.stale && !this.#closed && !this.sessionShouldClose.isSet) {
                this.#sessionError = new APIConnectionError({
                  message: error.message || "Gemini Live connection error"
                });
                this.markRestartNeeded(true);
              }
            },
            onclose: (event) => {
              if (event.code !== WS_CLOSE_NORMAL) {
                const entityLost = event.code === 1008 && !!this.sessionResumptionHandle && (event.reason || "").includes("Requested entity was not found");
                if (entityLost && !connected.stale && !this.#closed) {
                  this.sessionResumptionHandle = void 0;
                  this.resumptionChatCtx = void 0;
                }
                const isTruncated = event.reason && event.reason.length >= 120;
                const truncationNote = isTruncated ? " (message may be truncated - check model name and API permissions)" : "";
                const errorMsg = event.reason || `WebSocket closed with code ${event.code}`;
                this.#logger.error(
                  {
                    code: event.code,
                    "lk.pii.reason": event.reason,
                    reasonTruncated: event.reason.length >= 120
                  },
                  "Gemini Live connection closed unexpectedly"
                );
                const error = new APIStatusError({
                  message: `${errorMsg}${truncationNote}`,
                  options: {
                    statusCode: event.code,
                    retryable: false,
                    body: event.reason ? { reason: event.reason, code: event.code, truncated: isTruncated } : null
                  }
                });
                if (!connected.session) {
                  setupClosed.reject(error);
                } else if (!connected.stale && !this.#closed) {
                  this.#sessionError = error;
                  this.markRestartNeeded(true);
                }
              } else {
                this.#logger.debug(
                  { code: event.code, "lk.pii.reason": event.reason },
                  "Gemini Live session closed"
                );
                if (!connected.session) {
                  setupClosed.reject(
                    new APIConnectionError({
                      message: "Gemini Live closed the connection before the session was set up"
                    })
                  );
                }
              }
              if (!this.activeSession || !connected.session || this.activeSession === connected.session) {
                this.markCurrentGenerationDone();
              }
            }
          },
          config
        });
        setupClosed.await.catch(() => {
        });
        const session = await Promise.race([connecting, setupClosed.await]);
        connected.session = session;
        this._sessionId = (_a = session.setupComplete) == null ? void 0 : _a.sessionId;
        this.#logger.info({ sessionId: this._sessionId }, "connected to Gemini Realtime API");
        await sessionOpened.wait();
        const unlock = await this.sessionLock.lock();
        try {
          this.activeSession = session;
          if (this.sessionResumptionHandle && this.contextUpdated) {
            const [tools] = toToolsConfig({
              toolCtx: this._tools,
              geminiTools: this.options.geminiTools,
              toolBehavior: this.options.toolBehavior,
              useParametersJsonSchema: false
            });
            const resumableTools = (tools == null ? void 0 : tools.some((tool) => tool.retrieval !== void 0)) ? void 0 : tools ?? [];
            if (this.options.instructions !== void 0 || resumableTools !== void 0) {
              await session.sendContextUpdate({
                systemInstruction: this.options.instructions !== void 0 ? { parts: [{ text: this.options.instructions }] } : void 0,
                tools: resumableTools !== void 0 ? { tools: resumableTools } : void 0
              });
            }
          }
          let replayCtx = this._chatCtx;
          if (this.sessionResumptionHandle && this.resumptionChatCtx) {
            replayCtx = llm.ChatContext.empty();
            const diffOps = llm.computeChatCtxDiff(this.resumptionChatCtx, this._chatCtx);
            for (const [, itemId] of diffOps.toCreate) {
              const item = this._chatCtx.getById(itemId);
              if (item) replayCtx.items.push(item);
            }
          }
          const [turns] = await replayCtx.copy({
            excludeFunctionCall: true
          }).toProviderFormat("google", false);
          if (turns.length > 0) {
            await session.sendClientContent({ turns, turnComplete: false });
          }
        } finally {
          unlock();
        }
        const sendTask = Task.from((controller) => this.sendTask(session, controller));
        const restartWaitTask = Task.from(({ signal }) => {
          const abortEvent = new Event();
          signal.addEventListener("abort", () => abortEvent.set());
          return Promise.race([this.sessionShouldClose.wait(), abortEvent.wait()]);
        });
        await Promise.race([sendTask.result, restartWaitTask.result]);
        if (!restartWaitTask.done && this.#closed) {
          break;
        }
        await cancelAndWait([sendTask, restartWaitTask], 2e3);
        const sessionError = this.#sessionError;
        if (sessionError) {
          this.#sessionError = void 0;
          throw sessionError;
        }
      } catch (error) {
        this.#logger.error({ error }, "Gemini Realtime API error");
        if (this.#closed) break;
        if (maxRetries === 0) {
          this.#logger.error("failed to connect to Gemini Live");
          this.emitError(error, false);
          return;
        }
        if (this.numRetries >= maxRetries) {
          this.#logger.error({ maxRetries }, "failed to connect to Gemini Live");
          this.emitError(error, false);
          return;
        }
        if (error instanceof APIStatusError && error.statusCode === WS_CLOSE_CONTEXT_EXHAUSTED) {
          this.emitError(error, false);
          return;
        }
        if (!config) {
          this.emitError(error, false);
          return;
        }
        this.emitError(error, true);
        const retryInterval = this.numRetries === 100 ? 0 : this.options.connOptions.retryIntervalMs;
        this.#logger.warn(
          { attempt: this.numRetries, maxRetries, retryIntervalMs: retryInterval },
          "Gemini Realtime API connection failed; retrying"
        );
        await delay(retryInterval);
        this.numRetries++;
      } finally {
        connected.stale = true;
        await this.closeActiveSession();
      }
    }
  }
  async sendTask(session, controller) {
    try {
      while (!this.#closed && !this.sessionShouldClose.isSet && !controller.signal.aborted) {
        const msg = await this.messageChannel.get({ signal: controller.signal });
        if (controller.signal.aborted) break;
        const unlock = await this.sessionLock.lock();
        try {
          if (this.sessionShouldClose.isSet || this.activeSession !== session) {
            break;
          }
        } finally {
          unlock();
        }
        switch (msg.type) {
          case "content":
            if (LK_GOOGLE_DEBUG) {
              this.#logger.debug(
                {
                  eventType: msg.type,
                  "lk.pii.event": this.loggableClientEvent(msg)
                },
                "sent Gemini Live client event"
              );
            }
            await session.sendClientContent(toClientContentParams(msg.value));
            break;
          case "context_update":
            if (LK_GOOGLE_DEBUG) {
              this.#logger.debug(
                {
                  eventType: msg.type,
                  "lk.pii.event": this.loggableClientEvent(msg)
                },
                "sent Gemini Live client event"
              );
            }
            await session.sendContextUpdate(msg.value);
            break;
          case "tool_response":
            const { functionResponses } = msg.value;
            if (functionResponses) {
              if (LK_GOOGLE_DEBUG) {
                this.#logger.debug(
                  {
                    eventType: msg.type,
                    "lk.pii.event": this.loggableClientEvent(msg)
                  },
                  "sent Gemini Live client event"
                );
              }
              try {
                await session.sendToolResponse({
                  functionResponses
                });
                if (!this.isNonBlockingToolBehavior() && functionResponses.some((response) => response.willContinue !== true)) {
                  this.awaitingToolReply = true;
                }
              } finally {
                this.clearPendingToolCallIdsForResponses(functionResponses);
              }
            }
            break;
          case "realtime_input":
            const { mediaChunks, audio, activityStart, activityEnd, text } = msg.value;
            if (this.shouldBlockRealtimeInputForPendingTools()) {
              break;
            }
            if (mediaChunks) {
              for (const mediaChunk of mediaChunks) {
                await session.sendRealtimeInput({ media: mediaChunk });
              }
            }
            if (audio) {
              await session.sendRealtimeInput({ audio });
            }
            if (text) {
              await session.sendRealtimeInput({ text });
            }
            if (activityStart) await session.sendRealtimeInput({ activityStart });
            if (activityEnd) await session.sendRealtimeInput({ activityEnd });
            break;
          default:
            this.#logger.warn({ messageType: msg.type }, "received unhandled Gemini message type");
            break;
        }
      }
    } catch (e) {
      if (!this.sessionShouldClose.isSet) {
        this.#logger.error({ error: e }, "failed to send Gemini realtime data");
        this.#sessionError = e instanceof Error ? e : new Error(String(e), { cause: e });
        this.markRestartNeeded(true);
      }
    } finally {
      this.#logger.debug(
        {
          closed: this.#closed,
          sessionShouldClose: this.sessionShouldClose.isSet,
          aborted: controller.signal.aborted
        },
        "send task finished"
      );
    }
  }
  async onReceiveMessage(session, response) {
    var _a, _b, _c, _d, _e;
    const hasAudioData = (_c = (_b = (_a = response.serverContent) == null ? void 0 : _a.modelTurn) == null ? void 0 : _b.parts) == null ? void 0 : _c.some(
      (part) => {
        var _a2;
        return (_a2 = part.inlineData) == null ? void 0 : _a2.data;
      }
    );
    if (LK_GOOGLE_DEBUG) {
      this.#logger.debug(
        { "lk.pii.response": this.loggableServerMessage(response) },
        "received Gemini Live server event"
      );
    } else if (!hasAudioData) {
      this.#logger.debug(
        { "lk.pii.response": this.loggableServerMessage(response) },
        "received Gemini Live server event"
      );
    }
    const unlock = await this.sessionLock.lock();
    try {
      if (this.sessionShouldClose.isSet || this.activeSession !== session) {
        this.#logger.debug("session changed or closed; stopped receiving events");
        return;
      }
    } finally {
      unlock();
    }
    const voiceActivity = response.voiceActivity;
    const voiceActivityType = voiceActivity?.voiceActivityType ?? voiceActivity?.type;
    if (voiceActivityType === "ACTIVITY_START") {
      this.serverVoiceActivity = true;
      this.serverUserSpeaking = true;
      this.handleInputSpeechStarted();
    } else if (voiceActivityType === "ACTIVITY_END") {
      this.serverVoiceActivity = true;
      this.serverUserSpeaking = false;
      this.handleInputSpeechStopped();
    }
    const shouldStartNewGeneration = !this.currentGeneration || this.currentGeneration._done || !!this.pendingGenerationFut;
    if (shouldStartNewGeneration) {
      if ((_d = response.serverContent) == null ? void 0 : _d.interrupted) {
        this.earlyCompletionPending = false;
        if (!this.pendingGenerationFut) {
          this.handleInputSpeechStarted();
        }
        response.serverContent = {
          ...response.serverContent,
          interrupted: void 0
        };
        const sc = response.serverContent;
        const hasServerContent = !!(sc == null ? void 0 : sc.modelTurn) || (sc == null ? void 0 : sc.outputTranscription) != null || (sc == null ? void 0 : sc.inputTranscription) != null || (sc == null ? void 0 : sc.generationComplete) != null || (sc == null ? void 0 : sc.turnComplete) != null;
        if (!hasServerContent) {
          response.serverContent = void 0;
          if (LK_GOOGLE_DEBUG) {
            this.#logger.debug("ignoring empty server content");
          }
        }
      }
      if (this.isNewGeneration(response)) {
        this.startNewGeneration();
        if (LK_GOOGLE_DEBUG) {
          this.#logger.debug(
            { responseId: (_e = this.currentGeneration) == null ? void 0 : _e.responseId },
            "new Gemini generation started"
          );
        }
      }
    }
    if (response.sessionResumptionUpdate) {
      if (response.sessionResumptionUpdate.resumable && response.sessionResumptionUpdate.newHandle) {
        this.sessionResumptionHandle = response.sessionResumptionUpdate.newHandle;
        this.resumptionChatCtx = this._chatCtx.copy();
      }
    }
    try {
      if (response.serverContent) {
        this.handleServerContent(response.serverContent);
      }
      if (response.toolCall) {
        this.handleToolCall(response.toolCall);
      }
      if (response.toolCallCancellation) {
        this.handleToolCallCancellation(response.toolCallCancellation);
      }
      if (response.usageMetadata) {
        this.handleUsageMetadata(response.usageMetadata);
      }
      if (response.goAway) {
        this.handleGoAway(response.goAway);
      }
      if (this.numRetries > 0 && (response.serverContent || response.toolCall)) {
        this.numRetries = 0;
      }
    } catch (e) {
      if (!this.sessionShouldClose.isSet) {
        this.#logger.error({ error: e }, "failed to receive Gemini realtime data");
        this.#sessionError = e instanceof Error ? e : new Error(String(e), { cause: e });
        this.markRestartNeeded(true);
      }
    }
  }
  /// Truncate large base64/audio payloads for logging to avoid flooding logs
  truncateString(data, maxLength = 30) {
    return data.length > maxLength ? `${data.slice(0, maxLength)}\u2026` : data;
  }
  loggableClientEvent(event, maxLength = 30) {
    var _a, _b;
    const obj = { ...event };
    if (obj.type === "realtime_input" && ((_a = obj.value) == null ? void 0 : _a.mediaChunks)) {
      obj.value = {
        ...obj.value,
        mediaChunks: obj.value.mediaChunks.map(
          (mc) => ({
            ...mc,
            data: typeof mc.data === "string" ? this.truncateString(mc.data, maxLength) : mc.data
          })
        )
      };
    }
    if (obj.type === "realtime_input" && ((_b = obj.value) == null ? void 0 : _b.audio)) {
      const ac = obj.value.audio;
      obj.value = {
        ...obj.value,
        audio: {
          ...ac,
          data: typeof ac.data === "string" ? this.truncateString(ac.data, maxLength) : ac.data
        }
      };
    }
    return obj;
  }
  loggableServerMessage(message, maxLength = 30) {
    const obj = { ...message };
    if (obj.serverContent && obj.serverContent.modelTurn && Array.isArray(obj.serverContent.modelTurn.parts)) {
      obj.serverContent = { ...obj.serverContent };
      obj.serverContent.modelTurn = { ...obj.serverContent.modelTurn };
      obj.serverContent.modelTurn.parts = obj.serverContent.modelTurn.parts.map((part) => {
        var _a;
        if (((_a = part == null ? void 0 : part.inlineData) == null ? void 0 : _a.data) && typeof part.inlineData.data === "string") {
          return {
            ...part,
            inlineData: {
              ...part.inlineData,
              data: this.truncateString(part.inlineData.data, maxLength)
            }
          };
        }
        return part;
      });
    }
    return obj;
  }
  markCurrentGenerationDone(keepFunctionChannelOpen = false, gen) {
    const target = gen ?? this.currentGeneration;
    if (!target || target._done) {
      return;
    }
    this.handleInputSpeechStopped();
    const targetGen = target;
    if (targetGen.inputTranscription) {
      this.emit("input_audio_transcription_completed", {
        itemId: targetGen.inputId,
        transcript: targetGen.inputTranscription,
        isFinal: true,
        // This fires once the reply is done generating, seconds after the user
        // spoke, so hand over when the turn actually began. The generation is
        // created as soon as the server takes the turn, which is always before
        // any of its own audio reaches the room.
        turnStartedAt: targetGen._createdTimestamp
      });
      this._chatCtx.addMessage({
        role: "user",
        content: targetGen.inputTranscription,
        id: targetGen.inputId
      });
    }
    if (targetGen.outputText) {
      this._chatCtx.addMessage({
        role: "assistant",
        content: targetGen.outputText,
        id: targetGen.responseId
      });
    }
    if (this.options.outputAudioTranscription === void 0) {
      targetGen.textChannel.write("");
    }
    targetGen.textChannel.close();
    targetGen.audioChannel.close();
    if (!keepFunctionChannelOpen) {
      targetGen.functionChannel.close();
    }
    targetGen.messageChannel.close();
    targetGen._done = true;
  }
  emitError(error, recoverable) {
    const event = {
      type: "realtime_model_error",
      timestamp: Date.now(),
      // TODO(brian): add label to realtime model
      label: "google_realtime",
      error,
      recoverable
    };
    this.emit("error", event);
  }
  buildConnectConfig() {
    const opts = this.options;
    const [tools] = toToolsConfig({
      toolCtx: this._tools,
      geminiTools: this.options.geminiTools,
      toolBehavior: this.options.toolBehavior,
      useParametersJsonSchema: false
    });
    const config = {
      thinkingConfig: opts.thinkingConfig,
      responseModalities: opts.responseModalities,
      systemInstruction: opts.instructions ? {
        parts: [{ text: opts.instructions }]
      } : void 0,
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: opts.voice
          }
        },
        languageCode: opts.language
      },
      tools,
      inputAudioTranscription: opts.inputAudioTranscription,
      outputAudioTranscription: opts.outputAudioTranscription,
      sessionResumption: this.sessionResumptionHandle ? { handle: this.sessionResumptionHandle } : {}
    };
    if (opts.temperature !== void 0) {
      config.temperature = opts.temperature;
    }
    if (opts.maxOutputTokens !== void 0) {
      config.maxOutputTokens = opts.maxOutputTokens;
    }
    if (opts.topP !== void 0) {
      config.topP = opts.topP;
    }
    if (opts.topK !== void 0) {
      config.topK = opts.topK;
    }
    if (opts.mediaResolution !== void 0) {
      config.mediaResolution = opts.mediaResolution;
    }
    if (opts.proactivity !== void 0) {
      config.proactivity = { proactiveAudio: opts.proactivity };
    }
    if (opts.enableAffectiveDialog !== void 0) {
      config.enableAffectiveDialog = opts.enableAffectiveDialog;
    }
    if (opts.realtimeInputConfig !== void 0) {
      config.realtimeInputConfig = opts.realtimeInputConfig;
    }
    if (opts.contextWindowCompression !== void 0) {
      config.contextWindowCompression = opts.contextWindowCompression;
    }
    return config;
  }
  startNewGeneration() {
    this.awaitingToolReply = false;
    const previousGen = this.currentGeneration;
    const previousHadOpenFunctionChannel = previousGen && !previousGen.functionChannel.closed;
    if (previousGen && previousHadOpenFunctionChannel) {
      previousGen.functionChannel.close();
    }
    if (previousGen && !previousGen._done) {
      if (previousHadOpenFunctionChannel) {
        this.generationPendingTurnComplete = previousGen;
      } else {
        this.#logger.warn("starting new generation while another is active. Finalizing previous");
        this.markCurrentGenerationDone();
      }
    }
    const responseId = shortuuid("GR_");
    this.currentGeneration = {
      messageChannel: stream.createStreamChannel(),
      functionChannel: stream.createStreamChannel(),
      responseId,
      inputId: shortuuid("GI_"),
      textChannel: stream.createStreamChannel(),
      audioChannel: stream.createStreamChannel(),
      inputTranscription: "",
      outputText: "",
      _createdTimestamp: Date.now(),
      _done: false
    };
    if (!this._realtimeModel.capabilities.audioOutput) {
      this.currentGeneration.audioChannel.close();
    }
    const modalities = this._realtimeModel.capabilities.audioOutput ? ["audio", "text"] : ["text"];
    this.currentGeneration.messageChannel.write({
      messageId: responseId,
      textStream: this.currentGeneration.textChannel.stream(),
      audioStream: this.currentGeneration.audioChannel.stream(),
      modalities: Promise.resolve(modalities)
    });
    const generationEvent = {
      messageStream: this.currentGeneration.messageChannel.stream(),
      functionStream: this.currentGeneration.functionChannel.stream(),
      userInitiated: false,
      responseId
    };
    if (this.pendingGenerationFut && !this.pendingGenerationFut.done) {
      generationEvent.userInitiated = true;
      this.pendingGenerationFut.resolve(generationEvent);
      this.pendingGenerationFut = void 0;
    } else {
      if (!this.serverVoiceActivity) {
        this.handleInputSpeechStarted();
      }
    }
    this.emit("generation_created", generationEvent);
  }
  handleInputSpeechStarted() {
    this.emit("input_speech_started", {});
  }
  handleInputSpeechStopped() {
    this.emit("input_speech_stopped", {
      userTranscriptionEnabled: false
    });
  }
  handleServerContent(serverContent) {
    if (!this.currentGeneration) {
      this.#logger.warn("received server content but no active generation");
      return;
    }
    const gen = this.currentGeneration;
    const discardOutput = this.earlyCompletionPending;
    const forwardModelText = !this._realtimeModel.capabilities.audioOutput || this.options.outputAudioTranscription === void 0;
    if (serverContent.modelTurn && !discardOutput) {
      const turn = serverContent.modelTurn;
      for (const part of turn.parts || []) {
        if (part.thought) {
          continue;
        }
        if (part.text && forwardModelText) {
          gen.outputText += part.text;
          gen.textChannel.write(part.text);
        }
        if (part.inlineData) {
          if (!gen._firstTokenTimestamp) {
            gen._firstTokenTimestamp = Date.now();
            if (!this.serverVoiceActivity) {
              this.handleInputSpeechStopped();
            }
          }
          try {
            if (!part.inlineData.data) {
              throw new Error("frameData is not bytes");
            }
            const binaryString = atob(part.inlineData.data);
            const len = binaryString.length;
            const bytes = new Uint8Array(len);
            for (let i = 0; i < len; i++) {
              bytes[i] = binaryString.charCodeAt(i);
            }
            const int16Array = new Int16Array(bytes.buffer);
            const audioFrame = new AudioFrame(
              int16Array,
              OUTPUT_AUDIO_SAMPLE_RATE,
              OUTPUT_AUDIO_CHANNELS,
              int16Array.length / OUTPUT_AUDIO_CHANNELS
            );
            gen.audioChannel.write(audioFrame);
          } catch (error) {
            this.#logger.debug({ error }, "failed to process Gemini audio frame");
          }
        }
      }
    }
    if (serverContent.inputTranscription && serverContent.inputTranscription.text) {
      let text = serverContent.inputTranscription.text;
      if (gen.inputTranscription === "") {
        text = text.trimStart();
      }
      gen.inputTranscription += text;
      this.emit("input_audio_transcription_completed", {
        itemId: gen.inputId,
        transcript: gen.inputTranscription,
        isFinal: false
      });
    }
    if (!discardOutput && serverContent.outputTranscription && serverContent.outputTranscription.text) {
      const text = serverContent.outputTranscription.text;
      gen.outputText += text;
      gen.textChannel.write(text);
    }
    if (serverContent.generationComplete || serverContent.turnComplete) {
      gen._completedTimestamp = Date.now();
    }
    if (serverContent.interrupted && !this.pendingGenerationFut) {
      this.handleInputSpeechStarted();
    }
    if (serverContent.turnComplete && !this.earlyCompletionPending) {
      if (this.generationPendingTurnComplete) {
        this.markCurrentGenerationDone(false, this.generationPendingTurnComplete);
        this.generationPendingTurnComplete = void 0;
      } else {
        this.markCurrentGenerationDone();
      }
    }
    if (this.earlyCompletionPending && (serverContent.turnComplete || serverContent.generationComplete || serverContent.interrupted)) {
      this.earlyCompletionPending = false;
    }
  }
  handleToolCall(toolCall) {
    if (!this.currentGeneration) {
      this.#logger.warn("received tool call but no active generation");
      return;
    }
    const gen = this.currentGeneration;
    if (gen.functionChannel.closed) {
      this.#logger.warn("received tool call but functionChannel is already closed");
      return;
    }
    for (const fc of toolCall.functionCalls || []) {
      if (!fc.name) {
        this.#logger.warn("received function call without name, skipping");
        continue;
      }
      const callId = fc.id || shortuuid("fnc-call-");
      this.pendingToolCallIds.add(callId);
      if (!fc.id) {
        this.syntheticCallIds.add(callId);
      }
      this.toolCallStatuses.set(callId, {
        name: fc.name,
        status: "pending",
        willContinueSent: false,
        createdAt: Date.now()
      });
      if (this.isNonBlockingToolBehavior()) {
        const continuingResponse = {
          id: fc.id || void 0,
          name: fc.name,
          response: {},
          willContinue: true
        };
        if (!this.options.vertexai && this.options.toolResponseScheduling !== void 0) {
          continuingResponse.scheduling = this.options.toolResponseScheduling;
        }
        this.sendClientEvent({
          type: "tool_response",
          value: {
            functionResponses: [continuingResponse]
          }
        });
        const status = this.toolCallStatuses.get(callId);
        if (status) {
          status.status = "continuing";
          status.willContinueSent = true;
          this.toolCallStatuses.set(callId, status);
        }
      }
      gen.functionChannel.write(
        llm.FunctionCall.create({
          callId,
          name: fc.name,
          args: fc.args ? JSON.stringify(fc.args) : ""
        })
      );
    }
    this.markCurrentGenerationDone();
  }
  handleToolCallCancellation(cancellation) {
    this.#logger.warn(
      {
        functionCallIds: cancellation.ids
      },
      "server cancelled tool calls"
    );
    for (const id of cancellation.ids || []) {
      this.pendingToolCallIds.delete(id);
      this.syntheticCallIds.delete(id);
      const status = this.toolCallStatuses.get(id);
      if (status) {
        status.status = "cancelled";
        this.toolCallStatuses.set(id, status);
      }
    }
  }
  clearPendingToolCallIdsForResponses(functionResponses) {
    for (const fr of functionResponses) {
      if (fr.willContinue === true) {
        continue;
      }
      const callId = fr.id ?? this.toolResponseCallIds.get(fr);
      if (callId) {
        this.pendingToolCallIds.delete(callId);
        this.syntheticCallIds.delete(callId);
      }
    }
  }
  handleUsageMetadata(usage) {
    if (!this.currentGeneration) {
      this.#logger.debug("received usage metadata but no active generation");
      return;
    }
    const gen = this.currentGeneration;
    const createdTimestamp = gen._createdTimestamp;
    const firstTokenTimestamp = gen._firstTokenTimestamp;
    const completedTimestamp = gen._completedTimestamp || Date.now();
    const ttftMs = firstTokenTimestamp ? firstTokenTimestamp - createdTimestamp : -1;
    const durationMs = completedTimestamp - createdTimestamp;
    const inputTokens = usage.promptTokenCount || 0;
    const outputTokens = usage.responseTokenCount || 0;
    const totalTokens = usage.totalTokenCount || 0;
    const reasoningTokens = usage.thoughtsTokenCount ?? void 0;
    const realtimeMetrics = {
      type: "realtime_model_metrics",
      timestamp: createdTimestamp,
      requestId: gen.responseId,
      ttftMs,
      durationMs,
      cancelled: gen._done && !gen._completedTimestamp,
      label: "google_realtime",
      inputTokens,
      outputTokens,
      reasoningTokens,
      totalTokens,
      tokensPerSecond: durationMs > 0 ? outputTokens / (durationMs / 1e3) : 0,
      inputTokenDetails: {
        ...this.tokenDetailsMap(usage.promptTokensDetails),
        cachedTokens: (usage.cacheTokensDetails || []).reduce(
          (sum, detail) => sum + (detail.tokenCount || 0),
          0
        ),
        cachedTokensDetails: this.tokenDetailsMap(usage.cacheTokensDetails)
      },
      outputTokenDetails: this.tokenDetailsMap(usage.responseTokensDetails)
    };
    this.emit("metrics_collected", realtimeMetrics);
  }
  tokenDetailsMap(tokenDetails) {
    const tokenDetailsMap = { audioTokens: 0, textTokens: 0, imageTokens: 0 };
    if (!tokenDetails) {
      return tokenDetailsMap;
    }
    for (const tokenDetail of tokenDetails) {
      if (!tokenDetail.tokenCount) {
        continue;
      }
      if (tokenDetail.modality === types.MediaModality.AUDIO) {
        tokenDetailsMap.audioTokens += tokenDetail.tokenCount;
      } else if (tokenDetail.modality === types.MediaModality.TEXT) {
        tokenDetailsMap.textTokens += tokenDetail.tokenCount;
      } else if (tokenDetail.modality === types.MediaModality.IMAGE) {
        tokenDetailsMap.imageTokens += tokenDetail.tokenCount;
      }
    }
    return tokenDetailsMap;
  }
  handleGoAway(goAway) {
    this.#logger.warn({ timeLeft: goAway.timeLeft }, "Gemini server indicates disconnection soon");
    const timeLeftMs = goAwayTimeLeftMs(goAway.timeLeft);
    const windowStart = Date.now() + Math.max(0, timeLeftMs - GO_AWAY_RESTART_WINDOW_MS);
    const deadline = Date.now() + Math.max(0, timeLeftMs - GO_AWAY_RESTART_MARGIN_MS);
    const session = this.activeSession;
    const restartWhenIdle = () => {
      var _a, _b;
      if (this.#closed || this.sessionShouldClose.isSet || this.activeSession !== session) {
        return;
      }
      const idle = (!this.currentGeneration || this.currentGeneration._done) && !(this.pendingGenerationFut && !this.pendingGenerationFut.done) && !this.shouldBlockRealtimeInputForPendingTools() && !this.awaitingToolReply && !this.inUserActivity;
      const now = Date.now();
      if (idle && now >= windowStart || now >= deadline) {
        this.sessionShouldClose.set();
        return;
      }
      (_b = (_a = setTimeout(
        restartWhenIdle,
        now < windowStart ? windowStart - now : GO_AWAY_IDLE_POLL_MS
      )).unref) == null ? void 0 : _b.call(_a);
    };
    restartWhenIdle();
  }
  async commitAudio() {
  }
  async clearAudio() {
  }
  *resampleAudio(frame) {
    if (this.inputResampler) {
      if (frame.sampleRate !== this.inputResamplerInputRate) {
        this.inputResampler.close();
        this.inputResampler = void 0;
        this.inputResamplerInputRate = void 0;
      }
    }
    if (this.inputResampler === void 0 && (frame.sampleRate !== INPUT_AUDIO_SAMPLE_RATE || frame.channels !== INPUT_AUDIO_CHANNELS)) {
      this.inputResampler = new AudioResampler(
        frame.sampleRate,
        INPUT_AUDIO_SAMPLE_RATE,
        INPUT_AUDIO_CHANNELS
      );
      this.inputResamplerInputRate = frame.sampleRate;
    }
    if (this.inputResampler) {
      for (const resampledFrame of this.inputResampler.push(frame)) {
        yield resampledFrame;
      }
    } else {
      yield frame;
    }
  }
  isNewGeneration(response) {
    if (this.earlyCompletionPending) {
      return false;
    }
    if (response.toolCall) {
      return true;
    }
    const serverContent = response.serverContent;
    return !!serverContent && (serverContent.modelTurn || serverContent.outputTranscription != null || serverContent.inputTranscription != null);
  }
}
export {
  DEFAULT_IMAGE_ENCODE_OPTIONS,
  RealtimeModel,
  RealtimeSession,
  goAwayTimeLeftMs,
  replyTurns,
  toClientContentParams
};
