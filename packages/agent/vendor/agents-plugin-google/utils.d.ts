import type * as types from '@google/genai';
import type { FunctionDeclaration } from '@google/genai';
import { llm } from '@livekit/agents';
import type { JSONSchema7 } from 'json-schema';
import { type LLMTools } from './tools.js';
/**
 * JSON Schema v7
 * @see https://tools.ietf.org/html/draft-handrews-json-schema-validation-01
 */
export type JSONSchema7Definition = JSONSchema7 | boolean;
/**
 * Converts JSON Schema 7 to OpenAPI Schema 3.0
 */
export declare function convertJSONSchemaToOpenAPISchema(jsonSchema: JSONSchema7Definition): unknown;
export declare function toFunctionDeclarations(toolCtx: llm.ToolContext, useParametersJsonSchema?: boolean): FunctionDeclaration[];
export declare function toToolsConfig({ toolCtx, geminiTools, toolBehavior, allowMixedTools, useParametersJsonSchema, }: {
    toolCtx?: llm.ToolContext;
    geminiTools?: LLMTools;
    toolBehavior?: types.Behavior;
    allowMixedTools?: boolean;
    useParametersJsonSchema?: boolean;
}): [types.Tool[] | undefined, boolean];
/**
 * Keep Gemini Developer API clients on `v1beta`, the default before `@google/genai` 3
 * moved it to `v1`.
 *
 * An explicit `apiVersion` or `httpOptions.apiVersion` wins, then `GOOGLE_GENAI_API_VERSION`
 * (`beta` means `v1beta`). Vertex AI clients keep their previous `v1beta1` default
 * independently of the environment setting.
 *
 * @internal
 */
export declare function withDefaultApiVersion(options: types.GoogleGenAIOptions): types.GoogleGenAIOptions;
