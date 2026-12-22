import { GoogleGenAI } from "@google/genai";
import {
  APIConnectionError,
  APIStatusError,
  AudioByteStream,
  isAPIError,
  shortuuid,
  tts
} from "@livekit/agents";
import { withDefaultApiVersion } from "../utils.js";
const DEFAULT_MODEL = "gemini-3.1-flash-tts-preview";
const DEFAULT_VOICE = "Kore";
const DEFAULT_SAMPLE_RATE = 24e3;
const NUM_CHANNELS = 1;
const DEFAULT_INSTRUCTIONS = "Say the text with a proper tone, don't omit or add any words";
const STYLE_METADATA_MODELS = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"];
function stylesPerPart(model) {
  return STYLE_METADATA_MODELS.some((family) => model.includes(family));
}
const RESPONSE_FORMAT = { audio: { mime_type: "AUDIO_L16" } };
const EXPRESSION_MARKER_RE = /<expr\b(?=[^>]*type="expression")[^>]*?\/\s*>/g;
class TTS extends tts.TTS {
  #opts;
  #client;
  label = "google.gemini.TTS";
  /**
   * Create a new instance of Gemini TTS.
   *
   * Environment Requirements:
   * - For VertexAI: Set the `GOOGLE_APPLICATION_CREDENTIALS` environment variable to the path of the service account key file.
   * - For Google Gemini API: Set the `apiKey` argument or the `GOOGLE_API_KEY` environment variable.
   *
   * @param opts - Configuration options for Gemini TTS
   */
  constructor({
    model = DEFAULT_MODEL,
    voiceName = DEFAULT_VOICE,
    apiKey,
    vertexai,
    project,
    location,
    instructions,
    customPronunciations,
    speakers,
    speaker
  } = {}) {
    super(DEFAULT_SAMPLE_RATE, NUM_CHANNELS, { streaming: false });
    const gcpProject = project || process.env.GOOGLE_CLOUD_PROJECT;
    const gcpLocation = location || process.env.GOOGLE_CLOUD_LOCATION || "us-central1";
    const useVertexai = vertexai ?? process.env.GOOGLE_GENAI_USE_VERTEXAI === "true";
    const geminiApiKey = apiKey || process.env.GOOGLE_API_KEY;
    let finalProject = gcpProject;
    let finalLocation = gcpLocation;
    let finalApiKey = geminiApiKey;
    if (useVertexai) {
      if (!finalProject) {
        throw new APIConnectionError({
          message: "Project ID is required for Vertex AI. Set via project option or GOOGLE_CLOUD_PROJECT environment variable"
        });
      }
      finalApiKey = void 0;
    } else {
      finalProject = void 0;
      finalLocation = void 0;
      if (!finalApiKey) {
        throw new APIConnectionError({
          message: "API key is required for Google API either via apiKey or GOOGLE_API_KEY environment variable"
        });
      }
    }
    const speakerMap = speakers ? { ...speakers } : void 0;
    if (speakerMap) {
      const count = Object.keys(speakerMap).length;
      if (count !== 2) {
        throw new Error(`\`speakers\` must name exactly 2 speakers, got ${count}`);
      }
      if (speaker === void 0) {
        throw new Error("`speaker` is required when `speakers` is set");
      }
      assertKnownSpeaker(speaker, speakerMap);
      if (!stylesPerPart(model)) {
        throw new Error(
          `multi-speaker needs a model that takes per-part speech_metadata; '${model}' does not`
        );
      }
    }
    this.#opts = {
      model,
      voiceName,
      vertexai: useVertexai,
      project: finalProject,
      location: finalLocation,
      // this family speaks anything left in a part's text, so the preamble would be read
      // aloud (measured: it roughly triples a short line). styledParts puts instructions in
      // speech_metadata.style instead.
      instructions: instructions ?? (stylesPerPart(model) ? void 0 : DEFAULT_INSTRUCTIONS),
      customPronunciations,
      speakers: speakerMap,
      speaker: speakerMap ? speaker : void 0
    };
    const clientOptions = useVertexai ? {
      vertexai: true,
      project: finalProject,
      location: finalLocation
    } : {
      apiKey: finalApiKey
    };
    this.#client = new GoogleGenAI(withDefaultApiVersion(clientOptions));
  }
  // only a model that can carry a style out of band declares the dialect; on the others a
  // marker would have nowhere to go and would be read aloud
  markupProviderKey() {
    return stylesPerPart(this.#opts.model) ? "gemini" : "";
  }
  synthesize(text, connOptions, abortSignal) {
    return new ChunkedStream(text, this, connOptions, abortSignal);
  }
  /**
   * Update the TTS options.
   *
   * @param opts - Options to update
   */
  updateOptions(opts) {
    if (opts.voiceName !== void 0) {
      this.#opts.voiceName = opts.voiceName;
    }
    if (opts.speaker !== void 0) {
      if (!this.#opts.speakers) {
        throw new Error("`speaker` needs a TTS constructed with `speakers`");
      }
      assertKnownSpeaker(opts.speaker, this.#opts.speakers);
      this.#opts.speaker = opts.speaker;
    }
  }
  stream() {
    throw new Error("Streaming is not supported on Gemini TTS");
  }
  get opts() {
    return this.#opts;
  }
  get client() {
    return this.#client;
  }
}
class ChunkedStream extends tts.ChunkedStream {
  #tts;
  #opts;
  label = "google.gemini.ChunkedStream";
  constructor(inputText, tts2, connOptions, abortSignal) {
    super(inputText, tts2, connOptions, abortSignal);
    this.#tts = tts2;
    this.#opts = snapshotOptions(tts2.opts);
  }
  async run() {
    const requestId = shortuuid();
    const bstream = new AudioByteStream(this.#tts.sampleRate, this.#tts.numChannels);
    const opts = this.#opts;
    const config = {
      responseModalities: ["AUDIO"],
      speechConfig: speechConfig(opts),
      abortSignal: this.abortSignal
    };
    let inputText = this.inputText;
    const instructions = [opts.instructions, formatCustomPronunciations(opts.customPronunciations)].filter((instruction) => !!instruction).join("\n");
    if (stylesPerPart(opts.model)) {
      config.httpOptions = {
        extraBody: { generationConfig: { response_format: RESPONSE_FORMAT } }
      };
    }
    const styledParts = this.#styledParts(instructions);
    if (!styledParts && instructions) {
      inputText = `${instructions}:
"${inputText}"`;
    }
    const contents = [
      {
        role: "user",
        parts: styledParts ?? [{ text: inputText }]
      }
    ];
    try {
      let lastFrame;
      const sendLastFrame = (final) => {
        if (lastFrame) {
          this.queue.put({
            requestId,
            frame: lastFrame,
            segmentId: requestId,
            final
          });
          lastFrame = void 0;
        }
      };
      const responseStream = await this.#tts.client.models.generateContentStream({
        model: opts.model,
        contents,
        config
      });
      for await (const response of responseStream) {
        await this.#processResponse(response, bstream, (frame) => {
          sendLastFrame(false);
          lastFrame = frame;
        });
      }
      for (const frame of bstream.flush()) {
        sendLastFrame(false);
        lastFrame = frame;
      }
      sendLastFrame(true);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        return;
      }
      if (isAPIError(error)) throw error;
      const err = error;
      if (err.code && err.code >= 400 && err.code < 500) {
        if (err.code === 429) {
          throw new APIStatusError({
            message: `Gemini TTS: Rate limit error - ${err.message || "Unknown error"}`,
            options: {
              statusCode: 429,
              retryable: true
            }
          });
        } else {
          throw new APIStatusError({
            message: `Gemini TTS: Client error (${err.code}) - ${err.message || "Unknown error"}`,
            options: {
              statusCode: err.code,
              retryable: false
            }
          });
        }
      }
      if (err.code && err.code >= 500) {
        throw new APIStatusError({
          message: `Gemini TTS: Server error (${err.code}) - ${err.message || "Unknown error"}`,
          options: {
            statusCode: err.code,
            retryable: true
          }
        });
      }
      throw new APIConnectionError({
        message: `Gemini TTS: Connection error - ${err.message || "Unknown error"}`,
        options: { retryable: true }
      });
    } finally {
      this.queue.close();
    }
  }
  /**
   * Build one request part per delivery style, or `undefined` if none is carried.
   *
   * Discrete events are already inline Gemini tags here (`convert` lowered them) and belong
   * in the words; the `expression` marker is the other channel and comes out, splitting the
   * text wherever the delivery changes:
   *
   * ```
   * {"parts": [{"text": "\"<chuckle> Sienna?\"",
   *             "speechMetadata": {"style": "Thoughtful, Quiet"}},
   *            {"text": "\"What's on your mind?\"",
   *             "speechMetadata": {"style": "Wistful"}}]}
   * ```
   *
   * The agent's stream adapter hands over one sentence at a time, so a turn usually makes
   * one part; a direct `synthesize()` call may carry several sentences, and each keeps the
   * style that governs it — including a leading one with no style of its own, which travels
   * as a plain part. Hence `splitExprMarkup`, not `splitAllMarkup` — the latter would take
   * the inline tags out too.
   */
  #styledParts(instructions) {
    var _a;
    const opts = this.#opts;
    if (!stylesPerPart(opts.model)) {
      return void 0;
    }
    const markup = this.#tts.markup;
    const text = markup.convert(markup.normalize(this.inputText));
    const lowered = text !== this.inputText;
    const bounds = [
      0,
      ...Array.from(text.matchAll(EXPRESSION_MARKER_RE), (m) => m.index),
      text.length
    ];
    const parts = [];
    let strippedAMarker = false;
    for (let i = 0; i + 1 < bounds.length; i++) {
      const [clean, markers] = tts.splitExprMarkup(text.slice(bounds[i], bounds[i + 1]));
      const expressions = markers.filter((t) => t.type === "expression");
      strippedAMarker ||= expressions.length > 0;
      const words = clean.trim();
      if (!words) continue;
      const part = { text: `"${words}"` };
      const metadata = {};
      const style = [instructions, (_a = expressions[0]) == null ? void 0 : _a.value].filter((p) => !!p).join(", ");
      if (style) {
        metadata.style = style;
      }
      if (opts.speaker) {
        metadata.speaker = opts.speaker;
      }
      if (Object.keys(metadata).length) {
        part.speechMetadata = metadata;
      }
      parts.push(part);
    }
    const carriesMarkup = lowered || strippedAMarker;
    if (!parts.length || !(carriesMarkup || parts.some((p) => p.speechMetadata))) {
      return void 0;
    }
    return parts;
  }
  async #processResponse(response, bstream, onFrame) {
    var _a, _b, _c;
    if (!response.candidates || response.candidates.length === 0) {
      return;
    }
    const candidate = response.candidates[0];
    if (!candidate || !((_a = candidate.content) == null ? void 0 : _a.parts)) {
      return;
    }
    for (const part of candidate.content.parts) {
      if (((_b = part.inlineData) == null ? void 0 : _b.data) && ((_c = part.inlineData.mimeType) == null ? void 0 : _c.startsWith("audio/"))) {
        const audioBuffer = Buffer.from(part.inlineData.data, "base64");
        for (const frame of bstream.write(audioBuffer)) {
          onFrame(frame);
        }
      }
    }
  }
}
function snapshotOptions(opts) {
  return {
    ...opts,
    speakers: opts.speakers ? { ...opts.speakers } : void 0,
    customPronunciations: opts.customPronunciations ? {
      pronunciations: opts.customPronunciations.pronunciations.map((p) => ({ ...p }))
    } : void 0
  };
}
function speechConfig(opts) {
  if (opts.speakers) {
    return {
      multiSpeakerVoiceConfig: {
        speakerVoiceConfigs: Object.entries(opts.speakers).map(([speaker, voiceName]) => ({
          speaker,
          voiceConfig: { prebuiltVoiceConfig: { voiceName } }
        }))
      }
    };
  }
  return { voiceConfig: { prebuiltVoiceConfig: { voiceName: opts.voiceName } } };
}
function assertKnownSpeaker(speaker, speakers) {
  if (!Object.hasOwn(speakers, speaker)) {
    throw new Error(
      `speaker '${speaker}' is not one of the configured speakers: ` + Object.keys(speakers).sort().join(", ")
    );
  }
}
function formatCustomPronunciations(customPronunciations) {
  if (!(customPronunciations == null ? void 0 : customPronunciations.pronunciations.length)) {
    return void 0;
  }
  const rules = customPronunciations.pronunciations.map((pronunciation) => {
    const encoding = pronunciation.phoneticEncoding ? ` using ${pronunciation.phoneticEncoding}` : "";
    return `- Pronounce "${pronunciation.phrase}" as "${pronunciation.pronunciation}"${encoding}`;
  });
  return ["Use these custom pronunciations when speaking the text:", ...rules].join("\n");
}
export {
  ChunkedStream,
  TTS
};
