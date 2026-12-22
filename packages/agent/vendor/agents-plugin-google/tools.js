import { llm } from "@livekit/agents";
class GeminiTool extends llm.ProviderTool {
}
class GoogleSearch extends GeminiTool {
  constructor(options = {}) {
    super({ id: "gemini_google_search" });
    this.options = options;
  }
  toToolConfig() {
    return { googleSearch: this.options };
  }
}
class GoogleMaps extends GeminiTool {
  constructor(options = {}) {
    super({ id: "gemini_google_maps" });
    this.options = options;
  }
  toToolConfig() {
    return { googleMaps: this.options };
  }
}
class URLContext extends GeminiTool {
  constructor() {
    super({ id: "gemini_url_context" });
  }
  toToolConfig() {
    return { urlContext: {} };
  }
}
class FileSearch extends GeminiTool {
  constructor(options) {
    super({ id: "gemini_file_search" });
    this.options = options;
  }
  toToolConfig() {
    return { fileSearch: this.options };
  }
}
class ToolCodeExecution extends GeminiTool {
  constructor() {
    super({ id: "gemini_code_execution" });
  }
  toToolConfig() {
    return { codeExecution: {} };
  }
}
class VertexRAGRetrieval extends GeminiTool {
  ragResources;
  similarityTopK;
  vectorDistanceThreshold;
  constructor({
    ragResources,
    similarityTopK = 3,
    vectorDistanceThreshold
  }) {
    super({ id: "gemini_vertex_rag_retrieval" });
    this.ragResources = ragResources;
    this.similarityTopK = similarityTopK;
    this.vectorDistanceThreshold = vectorDistanceThreshold;
  }
  toToolConfig() {
    return {
      retrieval: {
        vertexRagStore: {
          ragResources: this.ragResources.map((ragCorpus) => ({ ragCorpus })),
          similarityTopK: this.similarityTopK,
          vectorDistanceThreshold: this.vectorDistanceThreshold
        }
      }
    };
  }
}
export {
  FileSearch,
  GeminiTool,
  GoogleMaps,
  GoogleSearch,
  ToolCodeExecution,
  URLContext,
  VertexRAGRetrieval
};
