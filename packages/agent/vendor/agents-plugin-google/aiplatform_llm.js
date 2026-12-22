import { DEFAULT_API_CONNECT_OPTIONS, inference, llm } from "@livekit/agents";
import { GoogleAuth } from "google-auth-library";
import OpenAI from "openai";
function normalizeEndpointURL(endpointURL) {
  let end = endpointURL.length;
  while (end > 0 && endpointURL[end - 1] === "/") {
    end -= 1;
  }
  return endpointURL.slice(0, end);
}
function resolveTokenProvider(opts) {
  if (opts.tokenProvider) {
    return opts.tokenProvider;
  }
  if (opts.credentials) {
    return async () => {
      const accessToken = await opts.credentials.getAccessToken();
      const token = typeof accessToken === "string" ? accessToken : accessToken == null ? void 0 : accessToken.token;
      if (!token) {
        throw new Error("Google credentials did not return an access token");
      }
      return token;
    };
  }
  if (opts.accessToken) {
    return () => opts.accessToken;
  }
  const auth = new GoogleAuth({
    scopes: ["https://www.googleapis.com/auth/cloud-platform"]
  });
  let credentials;
  return async () => {
    credentials = credentials ?? auth.getClient();
    const accessToken = await (await credentials).getAccessToken();
    const token = typeof accessToken === "string" ? accessToken : accessToken == null ? void 0 : accessToken.token;
    if (!token) {
      throw new Error("Google application default credentials did not return an access token");
    }
    return token;
  };
}
function createGoogleAuthFetch(tokenProvider) {
  return async (input, init) => {
    const headers = new Headers(init == null ? void 0 : init.headers);
    headers.set("Authorization", `Bearer ${await tokenProvider()}`);
    return globalThis.fetch(input, { ...init, headers });
  };
}
class AIPlatformLLM extends llm.LLM {
  #opts;
  #client;
  constructor(opts) {
    super();
    const apiVersion = opts.apiVersion ?? "v1beta1";
    const location = opts.location ?? "us-central1";
    const model = opts.model ?? "gemma";
    const strictToolSchema = opts.strictToolSchema ?? true;
    this.#opts = {
      ...opts,
      apiVersion,
      location,
      model,
      strictToolSchema
    };
    if (opts.client) {
      this.#client = opts.client;
      return;
    }
    const baseURL = `${normalizeEndpointURL(opts.endpointURL)}/${apiVersion}/projects/${opts.project}/locations/${location}/endpoints/${opts.endpointId}`;
    this.#client = new OpenAI({
      apiKey: "ignored-auth-comes-from-google-auth",
      baseURL,
      fetch: createGoogleAuthFetch(
        resolveTokenProvider({
          accessToken: opts.accessToken,
          credentials: opts.credentials,
          tokenProvider: opts.tokenProvider
        })
      ),
      maxRetries: 0,
      timeout: opts.timeoutMs
    });
  }
  label() {
    return "google.AIPlatformLLM";
  }
  get model() {
    return this.#opts.model;
  }
  get provider() {
    return "Vertex AI Model Garden";
  }
  chat({
    chatCtx,
    toolCtx: toolCtxInput,
    connOptions = DEFAULT_API_CONNECT_OPTIONS,
    parallelToolCalls,
    toolChoice,
    extraKwargs
  }) {
    const toolCtx = llm.toToolContext(toolCtxInput);
    const extras = { ...extraKwargs };
    if (this.#opts.temperature !== void 0) {
      extras.temperature = this.#opts.temperature;
    }
    if (this.#opts.topP !== void 0) {
      extras.top_p = this.#opts.topP;
    }
    if (this.#opts.maxCompletionTokens !== void 0) {
      extras.max_completion_tokens = this.#opts.maxCompletionTokens;
    }
    if (this.#opts.extraBody !== void 0) {
      extras.extra_body = this.#opts.extraBody;
    }
    if (this.#opts.extraHeaders !== void 0) {
      extras.extra_headers = this.#opts.extraHeaders;
    }
    if (this.#opts.extraQuery !== void 0) {
      extras.extra_query = this.#opts.extraQuery;
    }
    parallelToolCalls = parallelToolCalls !== void 0 ? parallelToolCalls : this.#opts.parallelToolCalls;
    if (toolCtx && Object.keys(toolCtx.functionTools).length > 0 && parallelToolCalls !== void 0) {
      extras.parallel_tool_calls = parallelToolCalls;
    }
    toolChoice = toolChoice !== void 0 ? toolChoice : this.#opts.toolChoice;
    if (toolChoice !== void 0) {
      extras.tool_choice = toolChoice;
    }
    return new inference.LLMStream(this, {
      model: this.#opts.model,
      providerFmt: "openai",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      client: this.#client,
      chatCtx,
      toolCtx,
      connOptions,
      modelOptions: extras,
      strictToolSchema: this.#opts.strictToolSchema,
      gatewayOptions: void 0
    });
  }
}
export {
  AIPlatformLLM
};
