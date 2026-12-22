import { GoogleGenAI } from "@google/genai";
import {
  APIConnectionError,
  APIError,
  APIStatusError,
  llm
} from "@livekit/agents";
const REQUEST_ID_HEADER = "x-request-id";
class DecisionModel extends llm.DecisionModel {
  #model;
  #client;
  constructor({ model = "gemini-decision-1", apiKey, client } = {}) {
    super({ capabilities: { decisionKinds: ["probability", "choice", "score"] } });
    this.#model = model;
    if (client) {
      if (client.vertexai) {
        throw new TypeError("Gemini Decisions requires a Gemini Developer API client");
      }
      this.#client = client;
      return;
    }
    const geminiApiKey = apiKey ?? process.env.GOOGLE_API_KEY;
    if (!geminiApiKey) {
      throw new Error(
        "Gemini API key is required, either as an argument or set GOOGLE_API_KEY environment variable"
      );
    }
    this.#client = new GoogleGenAI({
      apiKey: geminiApiKey,
      vertexai: false,
      httpOptions: { retryOptions: { attempts: 1 } }
    });
  }
  get model() {
    return this.#model;
  }
  get provider() {
    return "google";
  }
  async _evaluateImpl({
    input,
    decisions,
    connOptions,
    abortSignal,
    extraHeaders
  }) {
    let raw;
    try {
      const headers = new Headers(extraHeaders);
      headers.delete("authorization");
      headers.delete("x-goog-api-key");
      headers.delete("content-type");
      headers.delete("accept");
      raw = await this.#client.decisions.create(
        {
          model: this.#model,
          input,
          questions: Object.fromEntries(
            Object.entries(decisions).map(([name, definition]) => [
              name,
              encodeQuestion(definition)
            ])
          ),
          // The SDK defaults to v1, which has no decisions endpoint.
          api_version: "v1beta"
        },
        {
          timeout_ms: connOptions.timeoutMs,
          signal: abortSignal,
          retries: { strategy: "none" },
          headers
        }
      );
    } catch (error) {
      throw toAPIError(error);
    }
    const decision = object(raw);
    if (!decision) throw invalidResponse();
    const answers = optionalObject(decision.answers);
    const feedback = optionalObject(decision.prompt_feedback);
    const usage = optionalObject(decision.usage);
    const inputTokens = usageCount(usage == null ? void 0 : usage.total_input_tokens);
    const outputTokens = usageCount(usage == null ? void 0 : usage.total_output_tokens);
    if (!answers || !feedback || !usage || inputTokens === null || outputTokens === null) {
      throw invalidResponse();
    }
    const blockReason = feedback.block_reason;
    if (blockReason) {
      const message = feedback.block_reason_message ?? blockReason;
      throw new APIError(`Gemini blocked the decision input: ${String(message)}`, {
        retryable: false
      });
    }
    const results = /* @__PURE__ */ Object.create(null);
    const errors = /* @__PURE__ */ Object.create(null);
    for (const [name, answer] of Object.entries(answers)) {
      if (!Object.hasOwn(decisions, name)) {
        throw new APIError("decision response contains unknown decisions", { retryable: false });
      }
      try {
        results[name] = decodeAnswer(answer, decisions[name]);
      } catch (error) {
        errors[name] = error instanceof APIError ? error.message : "invalid Gemini decision answer";
      }
    }
    return new llm.DecisionResponse({
      results,
      errors,
      model: this.#model,
      provider: this.provider,
      requestId: successRequestId(decision) ?? "",
      inputTokens,
      outputTokens
    });
  }
}
function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function optionalObject(value) {
  return value === void 0 || value === null ? {} : object(value);
}
function ownString(record, key) {
  const value = record && Object.hasOwn(record, key) ? record[key] : void 0;
  return typeof value === "string" ? value : void 0;
}
function usageCount(value) {
  if (value === void 0 || value === null) return void 0;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}
function invalidResponse(cause) {
  const error = new APIError("invalid Gemini decision response", { retryable: false });
  if (cause !== void 0) error.cause = cause;
  return error;
}
function successRequestId(decision) {
  const response = Object.hasOwn(decision, "sdkHttpResponse") ? object(decision.sdkHttpResponse) : void 0;
  const headers = response && Object.hasOwn(response, "headers") ? response.headers : void 0;
  if (headers instanceof Headers) return headers.get(REQUEST_ID_HEADER) ?? void 0;
  return ownString(object(headers), REQUEST_ID_HEADER);
}
function toAPIError(error) {
  if (error instanceof APIError) return error;
  if (error instanceof SyntaxError) return invalidResponse(error);
  const fields = object(error);
  const status = fields == null ? void 0 : fields.status;
  if (typeof status === "number") {
    const headers = fields == null ? void 0 : fields.headers;
    const requestId = headers instanceof Headers ? headers.get(REQUEST_ID_HEADER) : null;
    if (status >= 200 && status < 300) return invalidResponse(error);
    let body = typeof (fields == null ? void 0 : fields.body) === "string" ? fields.body : void 0;
    if (body !== void 0) {
      try {
        body = JSON.parse(body);
      } catch {
      }
    }
    const statusError = new APIStatusError({
      message: error instanceof Error ? error.message : "Gemini decision request failed",
      options: { statusCode: status, requestId, body: body ?? null }
    });
    statusError.cause = error;
    return statusError;
  }
  const connectionError = new APIConnectionError({ message: "Gemini decision request failed" });
  connectionError.cause = error;
  return connectionError;
}
function encodeQuestion(definition) {
  if (definition.kind === "probability") {
    return { type: "noul", instructions: definition.prompt };
  }
  if (definition.kind === "choice") {
    return {
      type: "choice",
      instructions: definition.prompt,
      criteria: { ...definition.options }
    };
  }
  return { type: "score", instructions: definition.prompt, criteria: [...definition.levels] };
}
function decodeAnswer(raw, definition) {
  const answer = object(raw);
  if (!answer) throw new Error("invalid answer");
  const confidence = requireNumber(answer.confidence);
  if (answer.type === "noul") {
    return new llm.ProbabilityResult({
      value: requireNumber(answer.noul),
      providerData: { confidence }
    });
  }
  if (answer.type === "choice") {
    if (typeof answer.choice !== "string") throw new Error("invalid choice");
    return new llm.ChoiceResult({
      value: answer.choice,
      probabilities: requireProbabilities(answer.probabilities),
      providerData: { confidence }
    });
  }
  if (answer.type === "score") {
    const score = requireNumber(answer.score);
    if (!object(answer.legend)) throw new Error("invalid score legend");
    const probabilities = {};
    for (const [level, probability] of Object.entries(requireProbabilities(answer.probabilities))) {
      if (!/^(0|[1-9]\d*)$/.test(level)) {
        throw new APIError("score distribution is not keyed by level", { retryable: false });
      }
      probabilities[Number(level)] = probability;
    }
    return new llm.ScoreResult({
      value: score,
      probabilities,
      levels: definition.kind === "score" ? [...definition.levels] : [],
      providerData: { confidence }
    });
  }
  throw new APIError("unsupported Gemini decision answer", { retryable: false });
}
function requireNumber(value) {
  if (typeof value !== "number") throw new Error("invalid number");
  return value;
}
function requireProbabilities(value) {
  const probabilities = object(value);
  if (!probabilities || Object.values(probabilities).some((probability) => typeof probability !== "number")) {
    throw new Error("invalid probabilities");
  }
  return probabilities;
}
export {
  DecisionModel
};
