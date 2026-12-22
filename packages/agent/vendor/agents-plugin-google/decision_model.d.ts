import { GoogleGenAI } from '@google/genai';
import { type APIConnectOptions, llm } from '@livekit/agents';
import type { DecisionModels } from './models.js';
/**
 * Options for a Gemini Developer API decision model.
 *
 * @public
 */
export interface DecisionModelOptions {
    /** Gemini decision model identifier. */
    model?: DecisionModels | (string & NonNullable<unknown>);
    /** Gemini API key. Defaults to `GOOGLE_API_KEY`. */
    apiKey?: string;
    /**
     * Caller-owned Gemini Developer API client, used instead of `apiKey`.
     * Per-call headers can override custom client defaults. The SDK still sets authentication
     * and JSON headers for the Decisions endpoint.
     */
    client?: GoogleGenAI;
}
/** Gemini's Decisions API (`POST /v1beta/decisions`). */
export declare class DecisionModel extends llm.DecisionModel {
    #private;
    constructor({ model, apiKey, client }?: DecisionModelOptions);
    get model(): string;
    get provider(): string;
    protected _evaluateImpl({ input, decisions, connOptions, abortSignal, extraHeaders, }: {
        input: string;
        decisions: Readonly<Record<string, llm.Decision>>;
        connOptions: APIConnectOptions;
        abortSignal: AbortSignal;
        extraHeaders?: Readonly<Record<string, string>>;
    }): Promise<llm.DecisionResponse>;
}
