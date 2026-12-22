import type * as types from '@google/genai';
import { type GenerateContentConfig, GoogleGenAI } from '@google/genai';
import type { APIConnectOptions } from '@livekit/agents';
import { llm } from '@livekit/agents';
import type { ChatModels } from './models.js';
import type { LLMTools } from './tools.js';
export declare const LONG_DECODE_MIN_OUTPUT_TOKENS = 32768;
export declare const LONG_DECODE_HTTP_TIMEOUT_MS: number;
export declare const LONG_DECODE_MAX_REQUESTS = 32;
export declare const LONG_DECODE_CONTEXT_WINDOW = 1000000;
export interface LLMOptions {
    model: string | ChatModels;
    apiKey?: string;
    temperature?: number;
    toolChoice?: llm.ToolChoice;
    vertexai?: boolean;
    project?: string;
    location?: string;
    maxOutputTokens?: number;
    topP?: number;
    topK?: number;
    presencePenalty?: number;
    frequencyPenalty?: number;
    thinkingConfig?: Omit<types.ThinkingConfig, 'thinkingLevel'> & {
        thinkingLevel?: types.ThinkingLevel | 'xhigh' | 'XHIGH';
    };
    automaticFunctionCallingConfig?: types.AutomaticFunctionCallingConfig;
    geminiTools?: LLMTools;
    httpOptions?: types.HttpOptions;
    seed?: number;
    serviceTier?: types.ServiceTier;
    cachedContent?: string;
    mediaResolution?: types.MediaResolution;
}
export declare class LLM extends llm.LLM {
    #private;
    label(): string;
    get model(): string;
    get provider(): string;
    protected _prewarmImpl(signal: AbortSignal): Promise<void>;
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
    constructor({ model, apiKey, vertexai, project, location, temperature, maxOutputTokens, topP, topK, presencePenalty, frequencyPenalty, toolChoice, thinkingConfig, automaticFunctionCallingConfig, geminiTools, httpOptions, seed, serviceTier, cachedContent, mediaResolution, }?: LLMOptions);
    chat({ chatCtx, toolCtx: toolCtxInput, connOptions, toolChoice, extraKwargs, geminiTools, }: {
        chatCtx: llm.ChatContext;
        toolCtx?: llm.ToolContextLike;
        connOptions?: APIConnectOptions;
        parallelToolCalls?: boolean;
        toolChoice?: llm.ToolChoice;
        extraKwargs?: Record<string, unknown>;
        geminiTools?: LLMTools;
    }): LLMStream;
}
export declare class LLMStream extends llm.LLMStream {
    #private;
    constructor(llm: LLM, { client, model, chatCtx, toolCtx, connOptions, extraKwargs, }: {
        client: GoogleGenAI;
        model: string;
        chatCtx: llm.ChatContext;
        toolCtx?: llm.ToolContext;
        connOptions: APIConnectOptions;
        extraKwargs: GenerateContentConfig;
    });
    protected run(): Promise<void>;
}
