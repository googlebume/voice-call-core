import type * as types from '@google/genai';
import { llm } from '@livekit/agents';
export type LLMTools = Omit<types.Tool, 'functionDeclarations'>;
export declare abstract class GeminiTool extends llm.ProviderTool {
    abstract toToolConfig(): types.Tool;
}
export declare class GoogleSearch extends GeminiTool {
    readonly options: types.GoogleSearch;
    constructor(options?: types.GoogleSearch);
    toToolConfig(): types.Tool;
}
export declare class GoogleMaps extends GeminiTool {
    readonly options: types.GoogleMaps;
    constructor(options?: types.GoogleMaps);
    toToolConfig(): types.Tool;
}
export declare class URLContext extends GeminiTool {
    constructor();
    toToolConfig(): types.Tool;
}
export interface FileSearchOptions extends types.FileSearch {
    fileSearchStoreNames: string[];
}
export declare class FileSearch extends GeminiTool {
    readonly options: FileSearchOptions;
    constructor(options: FileSearchOptions);
    toToolConfig(): types.Tool;
}
export declare class ToolCodeExecution extends GeminiTool {
    constructor();
    toToolConfig(): types.Tool;
}
export interface VertexRAGRetrievalOptions {
    ragResources: string[];
    similarityTopK?: number;
    vectorDistanceThreshold?: number;
}
export declare class VertexRAGRetrieval extends GeminiTool {
    readonly ragResources: string[];
    readonly similarityTopK: number;
    readonly vectorDistanceThreshold?: number;
    constructor({ ragResources, similarityTopK, vectorDistanceThreshold, }: VertexRAGRetrievalOptions);
    toToolConfig(): types.Tool;
}
