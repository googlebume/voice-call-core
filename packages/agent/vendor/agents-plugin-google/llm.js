import {
  FunctionCallingConfigMode,
  GoogleGenAI,
  ThinkingLevel
} from "@google/genai";
import {
  APIConnectionError,
  APIStatusError,
  DEFAULT_API_CONNECT_OPTIONS,
  llm,
  log,
  shortuuid
} from "@livekit/agents";
import { toToolsConfig, withDefaultApiVersion } from "./utils.js";
function isGemini3Model(model) {
  const modelLower = model.toLowerCase();
  return modelLower.includes("gemini-3");
}
function isGemini4Model(model) {
  return model.toLowerCase().includes("gemini-4");
}
function putUserTurnBeforeOpeningToolCall(contents) {
  var _a, _b, _c;
  if ((_c = (_b = (_a = contents[0]) == null ? void 0 : _a.parts) == null ? void 0 : _b[0]) == null ? void 0 : _c.functionCall) {
    contents.unshift({ role: "user", parts: [{ text: "." }] });
  }
}
function isGemini3OrNewer(model) {
  return isGemini3Model(model) || isGemini4Model(model);
}
function isGemma4Model(model) {
  return model.toLowerCase().includes("gemma-4-");
}
function supportsThinkingLevel(model) {
  return isGemini3OrNewer(model) || isGemma4Model(model);
}
function supportsXHighThinking(model) {
  const modelLower = model.toLowerCase();
  return modelLower.includes("gemini-4-hydrogen") || modelLower.includes("gemini-4-neon");
}
function validateThinkingLevel(model, level) {
  if ((level == null ? void 0 : level.toUpperCase()) === "XHIGH" && !supportsXHighThinking(model)) {
    throw new Error(`Model ${model} does not support thinkingLevel 'xhigh'.`);
  }
}
function normalizeThinkingConfig(thinkingConfig) {
  if (thinkingConfig.thinkingLevel === void 0) {
    return thinkingConfig;
  }
  return {
    ...thinkingConfig,
    // @google/genai has no XHIGH enum member and would otherwise send it as typed.
    thinkingLevel: thinkingConfig.thinkingLevel.toUpperCase()
  };
}
const LONG_DECODE_MIN_OUTPUT_TOKENS = 32768;
const LONG_DECODE_HTTP_TIMEOUT_MS = 20 * 60 * 1e3;
const LONG_DECODE_MAX_REQUESTS = 32;
const LONG_DECODE_CONTEXT_WINDOW = 1e6;
const callerSetMaxOutputTokensConfigs = /* @__PURE__ */ new WeakSet();
function toFunctionCallingConfig(toolChoice, toolCtx) {
  if (toolChoice === void 0) {
    return void 0;
  }
  if (typeof toolChoice === "object" && toolChoice.type === "function") {
    return {
      mode: FunctionCallingConfigMode.ANY,
      allowedFunctionNames: [toolChoice.function.name]
    };
  }
  if (toolChoice === "required") {
    const toolNames = llm.sortedToolNames(toolCtx);
    return {
      mode: FunctionCallingConfigMode.ANY,
      allowedFunctionNames: toolNames.length > 0 ? toolNames : void 0
    };
  }
  if (toolChoice === "auto") {
    return { mode: FunctionCallingConfigMode.AUTO };
  }
  if (toolChoice === "none") {
    return { mode: FunctionCallingConfigMode.NONE };
  }
  throw new Error(`Invalid tool choice: ${toolChoice}`);
}
function isGemini3FlashModel(model) {
  const modelLower = model.toLowerCase();
  return modelLower.includes("gemini-3") && modelLower.includes("flash");
}
class LLM extends llm.LLM {
  #opts;
  #warnedAboutThinkingOption = false;
  #client;
  label() {
    return "google.LLM";
  }
  get model() {
    return this.#opts.model;
  }
  get provider() {
    if (this.#opts.vertexai) {
      return "Vertex AI";
    }
    return "Gemini";
  }
  async _prewarmImpl(signal) {
    await this.#client.models.list({ config: { pageSize: 1, abortSignal: signal } });
  }
  /**
   * Create a new instance of Google GenAI LLM.
   *
   * Environment Requirements:
   * - For VertexAI: Set the `GOOGLE_APPLICATION_CREDENTIALS` environment variable to the path of the service account key file or use any of the other Google Cloud auth methods.
   * The Google Cloud project and location can be set via `project` and `location` arguments or the environment variables
   * `GOOGLE_CLOUD_PROJECT` and `GOOGLE_CLOUD_LOCATION`. By default, the project is inferred from the service account key file,
   * and the location defaults to "us-central1".
   * - For Google Gemini API: Set the `apiKey` argument or the `GOOGLE_API_KEY` environment variable.
   *
   * @param model - The model name to use. Defaults to "gemini-2.0-flash-001".
   * @param apiKey - The API key for Google Gemini. If not provided, it attempts to read from the `GOOGLE_API_KEY` environment variable.
   * @param vertexai - Whether to use VertexAI. If not provided, it attempts to read from the `GOOGLE_GENAI_USE_VERTEXAI` environment variable. Defaults to false.
   * @param project - The Google Cloud project to use (only for VertexAI). Defaults to undefined.
   * @param location - The location to use for VertexAI API requests. Default value is "us-central1".
   * @param temperature - Sampling temperature for response generation. Defaults to undefined.
   * @param maxOutputTokens - Maximum number of tokens to generate in the output. Defaults to undefined.
   * @param topP - The nucleus sampling probability for response generation. Defaults to undefined.
   * @param topK - The top-k sampling value for response generation. Defaults to undefined.
   * @param presencePenalty - Penalizes the model for generating previously mentioned concepts. Defaults to undefined.
   * @param frequencyPenalty - Penalizes the model for repeating words. Defaults to undefined.
   * @param toolChoice - Specifies whether to use tools during response generation. Defaults to "auto".
   * @param thinkingConfig - The thinking configuration for response generation. Gemini 3.1 models use `thinkingLevel`; Gemini 2.5 models use `thinkingBudget`. Defaults to undefined.
   * @param automaticFunctionCallingConfig - The automatic function calling configuration for response generation. Defaults to undefined.
   * @param geminiTools - The Gemini-specific tools to use for the session.
   * @param httpOptions - The HTTP options to use for the session.
   * @param seed - Random seed for reproducible results. Defaults to undefined.
   * @param serviceTier - The service tier for the request (e.g. ServiceTier.PRIORITY). Defaults to undefined.
   * @param cachedContent - Resource name of an explicit context cache to attach to every request from this LLM instance, e.g. `cachedContents/abc123` for the Gemini API or `projects/<project>/locations/<location>/cachedContents/abc123` for VertexAI. The cache must already exist. When set, `systemInstruction`, `tools`, and `toolConfig` are omitted from outgoing requests because Gemini requires those fields to live inside the cached content resource.
   * @param mediaResolution - The media resolution for the request. Defaults to undefined.
   */
  constructor({
    model,
    apiKey,
    vertexai,
    project,
    location,
    temperature,
    maxOutputTokens,
    topP,
    topK,
    presencePenalty,
    frequencyPenalty,
    toolChoice,
    thinkingConfig,
    automaticFunctionCallingConfig,
    geminiTools,
    httpOptions,
    seed,
    serviceTier,
    cachedContent,
    mediaResolution
  } = {
    model: "gemini-2.0-flash-001"
  }) {
    super();
    const useVertexAI = vertexai ?? (process.env.GOOGLE_GENAI_USE_VERTEXAI === "true" || process.env.GOOGLE_GENAI_USE_VERTEXAI === "1");
    let gcpProject = project ?? process.env.GOOGLE_CLOUD_PROJECT;
    let gcpLocation = location ?? process.env.GOOGLE_CLOUD_LOCATION;
    let geminiApiKey = apiKey ?? process.env.GOOGLE_API_KEY;
    if (useVertexAI) {
      if (!gcpProject) {
        throw new Error(
          "Project ID is required for Vertex AI. Set via project option or GOOGLE_CLOUD_PROJECT environment variable"
        );
      }
      geminiApiKey = void 0;
    } else {
      gcpProject = void 0;
      gcpLocation = void 0;
      if (!geminiApiKey) {
        throw new Error(
          "API key is required for Google API either via apiKey or GOOGLE_API_KEY environment variable"
        );
      }
    }
    if ((thinkingConfig == null ? void 0 : thinkingConfig.thinkingBudget) !== void 0) {
      const budget = thinkingConfig.thinkingBudget;
      if (budget < 0 || budget > 24576) {
        throw new Error("thinkingBudget inside thinkingConfig must be between 0 and 24576");
      }
    }
    if ((thinkingConfig == null ? void 0 : thinkingConfig.thinkingLevel) !== void 0 && isGemma4Model(model) && ![ThinkingLevel.MINIMAL, ThinkingLevel.HIGH].includes(
      thinkingConfig.thinkingLevel.toUpperCase()
    )) {
      throw new Error(
        `Model ${model} only supports thinkingLevel 'minimal' (thinking off) or 'high' (thinking on), got ${JSON.stringify(thinkingConfig.thinkingLevel)}.`
      );
    }
    validateThinkingLevel(model, thinkingConfig == null ? void 0 : thinkingConfig.thinkingLevel);
    const clientOptions = useVertexAI ? {
      vertexai: true,
      project: gcpProject,
      location: gcpLocation
    } : {
      apiKey: geminiApiKey
    };
    this.#client = new GoogleGenAI(withDefaultApiVersion(clientOptions));
    this.#opts = {
      model,
      vertexai: useVertexAI,
      project: gcpProject,
      location: gcpLocation,
      temperature,
      maxOutputTokens,
      topP,
      topK,
      presencePenalty,
      frequencyPenalty,
      toolChoice,
      thinkingConfig,
      automaticFunctionCallingConfig,
      geminiTools,
      httpOptions,
      seed,
      serviceTier,
      cachedContent,
      mediaResolution,
      apiKey
    };
  }
  chat({
    chatCtx,
    toolCtx: toolCtxInput,
    connOptions = DEFAULT_API_CONNECT_OPTIONS,
    toolChoice,
    extraKwargs,
    geminiTools
  }) {
    const toolCtx = llm.toToolContext(toolCtxInput);
    const extras = { ...extraKwargs };
    if (this.#opts.httpOptions !== void 0 && extras.httpOptions === void 0) {
      extras.httpOptions = this.#opts.httpOptions;
    }
    toolChoice = toolChoice !== void 0 ? toolChoice : this.#opts.toolChoice;
    geminiTools = geminiTools !== void 0 ? geminiTools : this.#opts.geminiTools;
    const allowMixedTools = isGemini3OrNewer(this.#opts.model) && !this.#opts.vertexai;
    const usingCache = this.#opts.cachedContent !== void 0 || "cachedContent" in extras;
    if (usingCache) {
      const dropped = ["tools", "toolConfig"].filter((key) => key in extras);
      delete extras.tools;
      delete extras.toolConfig;
      const hasTools = toolCtx !== void 0 && (Object.keys(toolCtx.functionTools).length > 0 || toolCtx.providerTools.length > 0) || geminiTools !== void 0 || dropped.length > 0;
      if (hasTools) {
        log().warn(
          { model: this.#opts.model },
          "gemini llm: ignoring tools; bake them into the CachedContent resource"
        );
      }
    } else {
      const [toolsConfig, mixed] = toToolsConfig({ toolCtx, geminiTools, allowMixedTools });
      const functionCallingConfig = toFunctionCallingConfig(toolChoice, toolCtx);
      if (functionCallingConfig !== void 0 || mixed) {
        extras.toolConfig = {
          ...extras.toolConfig ?? {},
          ...functionCallingConfig !== void 0 ? { functionCallingConfig } : {},
          includeServerSideToolInvocations: mixed || void 0
        };
      }
      if (toolsConfig !== void 0) {
        extras.tools = toolsConfig;
      }
    }
    if (isGemini4Model(this.#opts.model)) {
      const ignored = [];
      for (const name of ["temperature", "topP", "topK"]) {
        if (this.#opts[name] !== void 0) {
          ignored.push(name);
          this.#opts[name] = void 0;
        }
        if (extras[name] !== void 0 && !ignored.includes(name)) {
          ignored.push(name);
        }
        delete extras[name];
      }
      if (ignored.length > 0) {
        log().warn(
          { model: this.#opts.model, dropped: ignored.sort() },
          "gemini llm: model ignores sampling parameters, dropping them from the request"
        );
      }
    }
    if (this.#opts.temperature !== void 0) {
      extras.temperature = this.#opts.temperature;
    }
    if (this.#opts.topP !== void 0) {
      extras.topP = this.#opts.topP;
    }
    if (this.#opts.topK !== void 0) {
      extras.topK = this.#opts.topK;
    }
    if (isGemini4Model(this.#opts.model) && extras.automaticContinuation) {
      log().warn(
        { model: this.#opts.model },
        "gemini llm: automaticContinuation is driven by this plugin for long decode and cannot be turned back on; ignoring it"
      );
    }
    if (isGemini4Model(this.#opts.model)) {
      delete extras.automaticContinuation;
    }
    if (this.#opts.maxOutputTokens !== void 0) {
      extras.maxOutputTokens = this.#opts.maxOutputTokens;
    }
    const callerSetMaxOutputTokens = extras.maxOutputTokens !== void 0;
    if (callerSetMaxOutputTokens) {
      callerSetMaxOutputTokensConfigs.add(extras);
    }
    if (isGemini4Model(this.#opts.model)) {
      if (extras.maxOutputTokens === void 0) {
        extras.maxOutputTokens = LONG_DECODE_MIN_OUTPUT_TOKENS;
      } else if (extras.maxOutputTokens < LONG_DECODE_MIN_OUTPUT_TOKENS) {
        log().warn(
          {
            model: this.#opts.model,
            maxOutputTokens: extras.maxOutputTokens,
            recommendedMinimum: LONG_DECODE_MIN_OUTPUT_TOKENS
          },
          "gemini llm: maxOutputTokens is below the recommended floor for this model; thinking shares the budget, so the turn may finish with no answer"
        );
      }
    }
    if (this.#opts.presencePenalty !== void 0) {
      extras.presencePenalty = this.#opts.presencePenalty;
    }
    if (this.#opts.frequencyPenalty !== void 0) {
      extras.frequencyPenalty = this.#opts.frequencyPenalty;
    }
    if (this.#opts.seed !== void 0) {
      extras.seed = this.#opts.seed;
    }
    if (this.#opts.thinkingConfig !== void 0) {
      const { includeThoughts, thinkingBudget, thinkingLevel } = this.#opts.thinkingConfig;
      if (supportsThinkingLevel(this.#opts.model)) {
        if (thinkingBudget !== void 0 && thinkingLevel === void 0 && !this.#warnedAboutThinkingOption) {
          log().warn(
            { model: this.#opts.model, hint: "use thinkingLevel instead" },
            "model does not support thinkingBudget; ignoring it"
          );
          this.#warnedAboutThinkingOption = true;
        }
        extras.thinkingConfig = {
          includeThoughts,
          thinkingLevel: thinkingLevel ?? (isGemini3Model(this.#opts.model) ? isGemini3FlashModel(this.#opts.model) ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW : void 0)
        };
      } else {
        if (thinkingLevel !== void 0 && thinkingBudget === void 0) {
          if (!this.#warnedAboutThinkingOption) {
            log().warn(
              { model: this.#opts.model, hint: "use a numeric thinkingBudget instead" },
              "model does not support thinkingLevel; ignoring it"
            );
            this.#warnedAboutThinkingOption = true;
          }
          extras.thinkingConfig = { includeThoughts };
        } else if (thinkingBudget !== void 0) {
          extras.thinkingConfig = { thinkingBudget, includeThoughts };
        } else {
          extras.thinkingConfig = normalizeThinkingConfig(this.#opts.thinkingConfig);
        }
      }
    }
    if (extras.thinkingConfig !== void 0) {
      extras.thinkingConfig = normalizeThinkingConfig(extras.thinkingConfig);
      validateThinkingLevel(this.#opts.model, extras.thinkingConfig.thinkingLevel);
    }
    if (this.#opts.automaticFunctionCallingConfig !== void 0) {
      extras.automaticFunctionCalling = this.#opts.automaticFunctionCallingConfig;
    }
    if (this.#opts.serviceTier !== void 0) {
      extras.serviceTier = this.#opts.serviceTier;
    }
    if (this.#opts.cachedContent !== void 0) {
      extras.cachedContent = this.#opts.cachedContent;
    }
    if (this.#opts.mediaResolution !== void 0) {
      extras.mediaResolution = this.#opts.mediaResolution;
    }
    return new LLMStream(this, {
      client: this.#client,
      model: this.#opts.model,
      chatCtx,
      toolCtx,
      connOptions,
      extraKwargs: extras
    });
  }
}
const BLOCKED_REASONS = [
  "SAFETY",
  "SPII",
  "PROHIBITED_CONTENT",
  "BLOCKLIST",
  "LANGUAGE",
  "RECITATION"
];
class LLMStream extends llm.LLMStream {
  #client;
  #model;
  #extraKwargs;
  #callerSetMaxOutputTokens;
  constructor(llm2, {
    client,
    model,
    chatCtx,
    toolCtx,
    connOptions,
    extraKwargs
  }) {
    super(llm2, { chatCtx, toolCtx, connOptions });
    this.#client = client;
    this.#model = model;
    this.#extraKwargs = extraKwargs;
    this.#callerSetMaxOutputTokens = callerSetMaxOutputTokensConfigs.has(extraKwargs);
  }
  async run() {
    var _a, _b, _c, _d;
    let retryable = true;
    const requestId = `google_${Date.now()}`;
    try {
      const [turns, extraData] = await this.chatCtx.toProviderFormat("google");
      const contents = turns.map((turn) => ({
        role: turn.role,
        parts: turn.parts
      }));
      if (isGemini4Model(this.#model)) {
        putUserTurnBeforeOpeningToolCall(contents);
      }
      let systemInstruction = void 0;
      if (extraData.systemMessages && extraData.systemMessages.length > 0) {
        systemInstruction = {
          parts: extraData.systemMessages.map((content) => ({ text: content }))
        };
      }
      const cachedContent = this.#extraKwargs.cachedContent;
      const usingCache = cachedContent !== void 0;
      const requestConfig = { ...this.#extraKwargs };
      if (!usingCache) {
        requestConfig.systemInstruction = systemInstruction;
      } else {
        const dropped = [];
        if ("systemInstruction" in requestConfig) {
          delete requestConfig.systemInstruction;
          dropped.push("systemInstruction");
        }
        if (systemInstruction && !dropped.includes("systemInstruction")) {
          dropped.push("systemInstruction");
        }
        if (dropped.length > 0) {
          this.logger.warn(
            { dropped, cachedContent },
            "dropping systemInstruction from Gemini request because cachedContent is set; this field must be baked into the CachedContent resource"
          );
        }
      }
      const longDecode = isGemini4Model(this.#model);
      const timeout = longDecode ? Math.max(this.connOptions.timeoutMs, LONG_DECODE_HTTP_TIMEOUT_MS) : this.connOptions.timeoutMs;
      const httpOptions = {
        ...this.#extraKwargs.httpOptions,
        timeout: ((_a = this.#extraKwargs.httpOptions) == null ? void 0 : _a.timeout) ?? Math.floor(timeout)
      };
      requestConfig.httpOptions = httpOptions;
      requestConfig.abortSignal = requestConfig.abortSignal ? AbortSignal.any([requestConfig.abortSignal, this.abortController.signal]) : this.abortController.signal;
      if (longDecode) {
        requestConfig.automaticContinuation = false;
      }
      let responseGenerated = false;
      let continuationToken;
      let maxOutputTokens = requestConfig.maxOutputTokens;
      let initialPromptTokens;
      let settledUsage = {
        completionTokens: 0,
        promptTokens: 0,
        promptCachedTokens: 0,
        totalTokens: 0
      };
      let requestLimitReached = true;
      for (let requestNo = 0; requestNo < LONG_DECODE_MAX_REQUESTS; requestNo++) {
        const config = requestNo === 0 ? requestConfig : { ...requestConfig, continuationToken, maxOutputTokens };
        let terminal;
        let checkpoint;
        let emittedSinceCheckpoint = false;
        let hopUsage;
        let streamError;
        try {
          const response = await this.#client.models.generateContentStream({
            model: this.#model,
            contents,
            config
          });
          for await (const chunk of response) {
            if (chunk.promptFeedback) {
              throw new APIStatusError({
                message: `Prompt feedback error: ${JSON.stringify(chunk.promptFeedback)}`,
                options: { retryable: false, requestId }
              });
            }
            if (chunk.usageMetadata) {
              const usage = chunk.usageMetadata;
              initialPromptTokens ??= usage.promptTokenCount;
              hopUsage = {
                completionTokens: usage.candidatesTokenCount || 0,
                promptTokens: usage.promptTokenCount || 0,
                promptCachedTokens: usage.cachedContentTokenCount || 0,
                totalTokens: usage.totalTokenCount || 0
              };
              this.queue.put({
                id: requestId,
                usage: {
                  completionTokens: settledUsage.completionTokens + hopUsage.completionTokens,
                  promptTokens: settledUsage.promptTokens + hopUsage.promptTokens,
                  promptCachedTokens: settledUsage.promptCachedTokens + hopUsage.promptCachedTokens,
                  totalTokens: settledUsage.totalTokens + hopUsage.totalTokens
                }
              });
            }
            if (!((_b = chunk.candidates) == null ? void 0 : _b[0])) {
              continue;
            }
            if (chunk.candidates.length > 1) {
              this.logger.warn(
                "Google LLM: there are multiple candidates in the response, returning response from the first one"
              );
            }
            const candidate = chunk.candidates[0];
            if (candidate.finishReason !== void 0) {
              terminal = candidate;
              if (BLOCKED_REASONS.includes(candidate.finishReason)) {
                throw new APIStatusError({
                  message: `Google LLM: generation blocked - ${candidate.finishReason}`,
                  options: { retryable: false, requestId }
                });
              }
            }
            for (const part of ((_c = candidate.content) == null ? void 0 : _c.parts) ?? []) {
              const chatChunk = this.#parsePart(requestId, part);
              if (chatChunk) {
                responseGenerated = true;
                retryable = false;
                emittedSinceCheckpoint = true;
                this.queue.put(chatChunk);
              }
            }
            if (candidate.continuationToken) {
              checkpoint = candidate.continuationToken;
              emittedSinceCheckpoint = false;
            }
          }
        } catch (error) {
          if (error instanceof APIStatusError || error instanceof APIConnectionError) {
            throw error;
          }
          streamError = error;
        }
        if (this.abortController.signal.aborted) {
          return;
        }
        if (((_d = config.abortSignal) == null ? void 0 : _d.aborted) && streamError !== void 0) {
          throw streamError;
        }
        if (hopUsage) {
          settledUsage = {
            completionTokens: settledUsage.completionTokens + hopUsage.completionTokens,
            promptTokens: settledUsage.promptTokens + hopUsage.promptTokens,
            promptCachedTokens: settledUsage.promptCachedTokens + hopUsage.promptCachedTokens,
            totalTokens: settledUsage.totalTokens + hopUsage.totalTokens
          };
        }
        const unfinished = terminal === void 0 || terminal.finishReason === "CONTINUATION";
        if (longDecode && checkpoint && unfinished && emittedSinceCheckpoint) {
          this.logger.warn(
            { model: this.#model },
            "Gemini output arrived after the last checkpoint; stopped to avoid repeating output"
          );
        } else if (longDecode && checkpoint && unfinished) {
          if (streamError !== void 0) {
            this.logger.warn(
              { model: this.#model, error: streamError },
              "Gemini stream ended early; resuming from the last checkpoint"
            );
          }
          continuationToken = checkpoint;
          continue;
        }
        if (streamError !== void 0) {
          throw streamError;
        }
        if (terminal === void 0) {
          this.logger.warn(
            { model: this.#model },
            "gemini llm: the stream ended without a finish reason, the answer may be incomplete"
          );
          requestLimitReached = false;
          break;
        }
        if (!longDecode || !terminal.continuationToken || terminal.finishReason !== "MAX_TOKENS") {
          requestLimitReached = false;
          break;
        }
        if (this.#callerSetMaxOutputTokens) {
          this.logger.warn(
            { model: this.#model, maxOutputTokens },
            "gemini llm: the answer is truncated, the output budget ran out; raise maxOutputTokens to let the model finish"
          );
          requestLimitReached = false;
          break;
        }
        if (initialPromptTokens === void 0) {
          this.logger.warn(
            { model: this.#model, maxOutputTokens },
            "gemini llm: the answer is truncated, maxOutputTokens cannot be raised without a prompt token count"
          );
          requestLimitReached = false;
          break;
        }
        const nextBudget = Math.min(
          (maxOutputTokens ?? LONG_DECODE_MIN_OUTPUT_TOKENS) * 2,
          LONG_DECODE_CONTEXT_WINDOW - initialPromptTokens
        );
        if (nextBudget <= (maxOutputTokens ?? 0)) {
          this.logger.warn(
            { model: this.#model, maxOutputTokens, promptTokens: initialPromptTokens },
            "gemini llm: the answer is truncated, the prompt leaves no room to raise maxOutputTokens any further"
          );
          requestLimitReached = false;
          break;
        }
        maxOutputTokens = nextBudget;
        continuationToken = terminal.continuationToken;
      }
      if (requestLimitReached) {
        this.logger.warn(
          { model: this.#model, requests: LONG_DECODE_MAX_REQUESTS },
          "gemini llm: long decode did not finish within its request limit, returning the answer truncated"
        );
      }
      if (!responseGenerated) {
        throw new APIStatusError({
          message: "Google LLM: no response generated",
          options: { retryable, requestId }
        });
      }
    } catch (error) {
      if (error instanceof APIStatusError || error instanceof APIConnectionError) {
        throw error;
      }
      const err = error;
      if (err.code && err.code >= 400 && err.code < 500) {
        if (err.code === 429) {
          throw new APIStatusError({
            message: `Google LLM: Rate limit error - ${err.message || "Unknown error"}`,
            options: {
              statusCode: 429,
              retryable: true
            }
          });
        } else {
          throw new APIStatusError({
            message: `Google LLM: Client error (${err.code}) - ${err.message || "Unknown error"}`,
            options: {
              statusCode: err.code,
              retryable: false
            }
          });
        }
      }
      if (err.code && err.code >= 500) {
        throw new APIStatusError({
          message: `Google LLM: Server error (${err.code}) - ${err.message || "Unknown error"}`,
          options: {
            statusCode: err.code,
            retryable
          }
        });
      }
      throw new APIConnectionError({
        message: `Google LLM: API error - ${err.message || "Unknown error"}`,
        options: {
          retryable
        }
      });
    }
  }
  #parsePart(id, part) {
    if (part.functionCall) {
      return {
        id,
        delta: {
          role: "assistant",
          toolCalls: [
            llm.FunctionCall.create({
              callId: part.functionCall.id || shortuuid("function_call_"),
              name: part.functionCall.name,
              args: JSON.stringify(part.functionCall.args),
              // Preserve thought signature for Gemini 3+ thinking mode
              thoughtSignature: part.thoughtSignature
            })
          ]
        }
      };
    }
    if (!part.text) {
      return null;
    }
    if (part.thought) {
      return null;
    }
    return {
      id,
      delta: {
        content: part.text,
        role: "assistant"
      }
    };
  }
}
export {
  LLM,
  LLMStream,
  LONG_DECODE_CONTEXT_WINDOW,
  LONG_DECODE_HTTP_TIMEOUT_MS,
  LONG_DECODE_MAX_REQUESTS,
  LONG_DECODE_MIN_OUTPUT_TOKENS
};
