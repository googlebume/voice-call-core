import { Plugin } from "@livekit/agents";
import * as beta from "./beta/index.js";
import * as realtime from "./realtime/index.js";
import {
  AIPlatformLLM
} from "./aiplatform_llm.js";
import { DecisionModel } from "./decision_model.js";
import { LLM, LLMStream } from "./llm.js";
export * from "./models.js";
export * from "./tools.js";
class GooglePlugin extends Plugin {
  constructor() {
    super({
      title: "google",
      version: "1.12.0",
      package: "@livekit/agents-plugin-google"
    });
  }
}
Plugin.registerPlugin(new GooglePlugin());
export {
  AIPlatformLLM,
  DecisionModel,
  LLM,
  LLMStream,
  beta,
  realtime
};
