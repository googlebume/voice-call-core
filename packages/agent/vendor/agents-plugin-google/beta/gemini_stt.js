import {
  AudioTranscriptionConfigMode,
  ApiError as GenAIAPIError,
  GoogleGenAI,
  Modality
} from "@google/genai";
import {
  APIConnectionError,
  APIError,
  APIStatusError,
  DEFAULT_API_CONNECT_OPTIONS,
  createTimedString,
  log,
  normalizeLanguage,
  stt,
  telemetry,
  waitForAbort
} from "@livekit/agents";
import { AudioFrame, AudioResampler } from "@livekit/rtc-node";
import { readFile } from "node:fs/promises";
import { withDefaultApiVersion } from "../utils.js";
const { ATTR_ERROR_TYPE, ATTR_LK_ERROR } = telemetry.traceTypes;
const DEFAULT_MODEL = "gemini-3.5-transcribe-live";
const DEFAULT_SAMPLE_RATE = 16e3;
const FINALIZE_TIMEOUT = 2e3;
const NORMAL_CLOSE_CODE = 1e3;
const MAX_DIARIZATION_DURATION_IN_S = 15 * 60;
const MAX_INLINE_REQUEST_BYTES = 100 * 1e3 * 1e3;
const MAX_UNREPORTED_AUDIO_IN_S = 5;
const UNARY_MODELS = /* @__PURE__ */ new Set(["gemini-transcribe-1"]);
function isUnaryModel(model) {
  return UNARY_MODELS.has(model.startsWith("models/") ? model.slice(7) : model);
}
function isSessionDurationClose(error) {
  const text = String(error);
  return text.includes("GoAway") || text.includes("session duration");
}
function parseOffset(offset) {
  if (!offset) return void 0;
  const value = Number(offset.endsWith("s") ? offset.slice(0, -1) : offset);
  return Number.isFinite(value) ? value : void 0;
}
const SENTENCE_PUNCTUATION = `.,;:!?"'()[]\u3001\u3002\uFF01\uFF0C\uFF1A\uFF1B\uFF1F`;
const ABUGIDA_RANGES = "\\u0e00-\\u0eff\\u1000-\\u109f\\u1780-\\u17ff";
const UNSPACED = `${ABUGIDA_RANGES}\\u3000-\\u303f\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef`;
const abugidaMarks = [];
for (const [start, end] of [
  [3584, 3839],
  [4096, 4255],
  [6016, 6143]
]) {
  for (let code = start; code <= end; code++) {
    const char = String.fromCodePoint(code);
    if (new RegExp("\\p{M}", "u").test(char)) abugidaMarks.push(`\\u{${code.toString(16)}}`);
  }
}
const FULLWIDTH_DIGITS = "\\uff10-\\uff19";
const FULLWIDTH_NUMBER = `[\\uff0b\\uff0d]?[${FULLWIDTH_DIGITS}]+(?:\\uff0c[${FULLWIDTH_DIGITS}]{3}(?![${FULLWIDTH_DIGITS}]))*(?:\\uff0e[${FULLWIDTH_DIGITS}]+)?`;
const LOCAL_DIGITS = "\\u0e50-\\u0e59\\u0ed0-\\u0ed9\\u1040-\\u1049\\u1090-\\u1099\\u17e0-\\u17e9";
const LOCAL_NUMBER = `[${LOCAL_DIGITS}]+(?:,[${LOCAL_DIGITS}]{3}(?![${LOCAL_DIGITS}]))*(?:\\.[${LOCAL_DIGITS}]+)?`;
const TOKEN = new RegExp(
  `${FULLWIDTH_NUMBER}|${LOCAL_NUMBER}|[${UNSPACED}](?:[\\u1039\\u17d2]\\S|[${abugidaMarks.join("")}])*|[^\\s${UNSPACED}]+`,
  "gu"
);
const ABUGIDA = new RegExp(`[${ABUGIDA_RANGES}]`, "u");
function isAbugidaLetter(char) {
  return ABUGIDA.test(char) && /[\p{L}\p{M}]/u.test(char);
}
function wordKey(word) {
  let start = 0;
  while (start < word.length && SENTENCE_PUNCTUATION.includes(word[start])) start++;
  const next = word[start] ?? "";
  if (start > 0 && word[start - 1] === "." && (new RegExp("\\p{Nd}", "u").test(next) || start === 1 && new RegExp("\\p{L}", "u").test(next))) {
    start--;
  }
  let end = word.length;
  while (end > start && SENTENCE_PUNCTUATION.includes(word[end - 1])) end--;
  return word.slice(start, end).toLocaleLowerCase();
}
function isSubsequence(tokens, of) {
  let index = 0;
  for (const token of tokens) {
    while (index < of.length && of[index] !== token) index++;
    if (index === of.length) return false;
    index++;
  }
  return true;
}
function matchingBlocks(a, b) {
  const positions = /* @__PURE__ */ new Map();
  b.forEach((value, index) => {
    const indices = positions.get(value);
    if (indices) indices.push(index);
    else positions.set(value, [index]);
  });
  const longest = (alo, ahi, blo, bhi) => {
    let best = { a: alo, b: blo, size: 0 };
    let previous = /* @__PURE__ */ new Map();
    for (let i = alo; i < ahi; i++) {
      const current = /* @__PURE__ */ new Map();
      for (const j of positions.get(a[i]) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const size = (previous.get(j - 1) ?? 0) + 1;
        current.set(j, size);
        if (size > best.size) best = { a: i - size + 1, b: j - size + 1, size };
      }
      previous = current;
    }
    while (best.a > alo && best.b > blo && a[best.a - 1] === b[best.b - 1]) {
      best = { a: best.a - 1, b: best.b - 1, size: best.size + 1 };
    }
    while (best.a + best.size < ahi && best.b + best.size < bhi && a[best.a + best.size] === b[best.b + best.size]) {
      best.size++;
    }
    return best;
  };
  const queue = [[0, a.length, 0, b.length]];
  const blocks = [];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop();
    const match = longest(alo, ahi, blo, bhi);
    if (!match.size) continue;
    blocks.push(match);
    if (alo < match.a && blo < match.b) queue.push([alo, match.a, blo, match.b]);
    if (match.a + match.size < ahi && match.b + match.size < bhi) {
      queue.push([match.a + match.size, ahi, match.b + match.size, bhi]);
    }
  }
  blocks.sort((left, right) => left.a - right.a || left.b - right.b);
  const merged = [];
  for (const block of blocks) {
    const last = merged.at(-1);
    if (last && last.a + last.size === block.a && last.b + last.size === block.b) {
      last.size += block.size;
    } else {
      merged.push({ ...block });
    }
  }
  merged.push({ a: a.length, b: b.length, size: 0 });
  return merged;
}
function smartTurnText(previous, document) {
  const old = [...previous.matchAll(TOKEN)].map((match) => wordKey(match[0]));
  const current = [...document.matchAll(TOKEN)];
  const keys = current.map((match) => wordKey(match[0]));
  if (isSubsequence(keys, old)) return "";
  const spans = [];
  let i = 0;
  let j = 0;
  for (const block of matchingBlocks(old, keys)) {
    const tag = i < block.a && j < block.b ? "replace" : j < block.b ? "insert" : "other";
    if (tag !== "other") {
      let start = current[j].index;
      let end = current[block.b - 1].index + current[block.b - 1][0].length;
      if (tag === "replace" && [...document.slice(start, end)].some(isAbugidaLetter)) {
        while (start > 0 && isAbugidaLetter(document[start - 1])) start--;
        while (end < document.length && isAbugidaLetter(document[end])) end++;
      }
      spans.push([start, end]);
    }
    i = block.a + block.size;
    j = block.b + block.size;
  }
  const merged = [];
  for (const [start, end] of spans.sort((left, right) => left[0] - right[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged.map(([start, end]) => document.slice(start, end)).join(" ");
}
class STT extends stt.STT {
  label = "google.gemini.STT";
  #opts;
  #client;
  #requestTimeout;
  constructor({
    model = DEFAULT_MODEL,
    language = "en-US",
    languageCodes,
    customVocabulary,
    mode,
    wordTimestamps = false,
    diarization = false,
    sampleRate = DEFAULT_SAMPLE_RATE,
    apiKey,
    vertexai,
    credentials,
    credentialsPath,
    project,
    location,
    httpOptions
  } = {}) {
    const unary = isUnaryModel(model);
    if ((wordTimestamps || diarization) && !unary) {
      throw new TypeError(
        "wordTimestamps and diarization are only supported by gemini-transcribe-1"
      );
    }
    if ((wordTimestamps || diarization) && mode === "smart") {
      throw new TypeError("wordTimestamps and diarization require verbatim mode");
    }
    if ((wordTimestamps || diarization) && (customVocabulary == null ? void 0 : customVocabulary.length)) {
      throw new TypeError("customVocabulary can't be combined with wordTimestamps or diarization");
    }
    super({
      streaming: !unary,
      interimResults: !unary,
      alignedTranscript: wordTimestamps || diarization ? "word" : false,
      diarization
    });
    this.#opts = {
      model,
      language: language === null ? null : normalizeLanguage(language),
      languageCodes,
      customVocabulary,
      mode,
      wordTimestamps,
      diarization,
      sampleRate
    };
    this.#client = createClient(
      { apiKey, vertexai, credentials, credentialsPath, project, location, httpOptions },
      unary ? "us" : "global"
    );
    this.#client.catch(() => {
    });
    this.#requestTimeout = (httpOptions == null ? void 0 : httpOptions.timeout) ?? DEFAULT_API_CONNECT_OPTIONS.timeoutMs;
  }
  get model() {
    return this.#opts.model;
  }
  get provider() {
    return "google";
  }
  async _recognize(buffer, abortSignal) {
    if (!isUnaryModel(this.#opts.model)) {
      throw new Error(
        `${this.#opts.model} only supports streaming; use gemini-transcribe-1 for recognize()`
      );
    }
    const frame = resample(concatFrames(buffer), this.#opts.sampleRate);
    const durationInS = frame.samplesPerChannel / frame.sampleRate;
    if (this.#opts.diarization && durationInS > MAX_DIARIZATION_DURATION_IN_S) {
      throw new TypeError(
        `${this.#opts.model} diarizes at most ${MAX_DIARIZATION_DURATION_IN_S / 60} minutes per request, and this clip is ${(durationInS / 60).toFixed(1)} minutes; split it into shorter clips`
      );
    }
    const wavSize = 44 + frame.samplesPerChannel * frame.channels * 2;
    const encodedSize = 4 * Math.ceil(wavSize / 3);
    if (encodedSize > MAX_INLINE_REQUEST_BYTES) {
      throw new TypeError(
        `this ${(durationInS / 60).toFixed(1)} minute clip is ${Math.round(encodedSize / 1e6)} MB encoded, over the ${MAX_INLINE_REQUEST_BYTES / 1e6} MB inline request limit; split it into shorter clips`
      );
    }
    const request = {
      model: this.#opts.model,
      input: [
        {
          type: "audio",
          mime_type: "audio/wav",
          data: createWav(frame).toString("base64")
        }
      ],
      generation_config: { transcription_config: transcriptionConfig(this.#opts) },
      store: false
    };
    let interaction;
    try {
      interaction = await (await this.#client).interactions.create(request, {
        // a timeout set in httpOptions applies, since this one takes precedence over it
        timeout: this.#requestTimeout,
        signal: abortSignal
      });
    } catch (error) {
      if (abortSignal == null ? void 0 : abortSignal.aborted) throw error;
      const logger = log();
      logger.warn(
        { [ATTR_ERROR_TYPE]: errorName(error), [ATTR_LK_ERROR]: String(error) },
        "Gemini STT request failed"
      );
      const status = providerStatus(error);
      if (status !== void 0) {
        throw new APIStatusError({
          message: `Gemini STT request failed (${errorName(error)})`,
          options: { statusCode: status, body: null }
        });
      }
      throw new APIConnectionError({
        message: `Gemini STT connection failed (${errorName(error)})`
      });
    }
    if (interaction.status !== void 0 && interaction.status !== "completed") {
      throw new APIConnectionError({
        message: `Gemini STT interaction ended with status ${JSON.stringify(interaction.status)}`
      });
    }
    return speechEventFromInteraction(interaction, this.#opts);
  }
  stream(options) {
    if (isUnaryModel(this.#opts.model)) {
      throw new Error(
        `${this.#opts.model} does not stream; give the AgentSession a VAD, wrap this STT in stt.StreamAdapter, or use a Live model`
      );
    }
    return new SpeechStream(
      this,
      {
        ...this.#opts,
        language: (options == null ? void 0 : options.language) !== void 0 ? normalizeLanguage(options.language) : this.#opts.language
      },
      this.#client,
      options == null ? void 0 : options.connOptions
    );
  }
  async close() {
    var _a;
    const client = await this.#client.catch(() => void 0);
    (_a = client == null ? void 0 : client.close) == null ? void 0 : _a.call(client);
    await super.close();
  }
}
async function createClient(options, defaultLocation) {
  let creds;
  let projectId = options.project;
  if (options.credentials) {
    if (typeof options.credentials === "string") {
      const account = JSON.parse(options.credentials);
      projectId ??= account.project_id;
      creds = account;
    } else {
      creds = options.credentials;
    }
  } else if (options.credentialsPath) {
    const account = JSON.parse(await readFile(options.credentialsPath, "utf8"));
    projectId ??= account.project_id;
    creds = account;
  }
  let enterprise = options.vertexai;
  if (enterprise === void 0) {
    if (options.apiKey !== void 0) enterprise = false;
    else if (creds || projectId || options.location) enterprise = true;
  }
  const clientOptions = {
    apiKey: options.apiKey,
    httpOptions: options.httpOptions
  };
  if (enterprise) {
    clientOptions.enterprise = true;
    if (projectId) clientOptions.project = projectId;
    clientOptions.location = options.location ?? defaultLocation;
    if (creds) {
      clientOptions.googleAuthOptions = {
        credentials: creds,
        scopes: ["https://www.googleapis.com/auth/cloud-platform"]
      };
    }
  }
  return new GoogleGenAI(withDefaultApiVersion(clientOptions));
}
function resolvedLanguageCodes(options) {
  if (options.languageCodes !== void 0) return options.languageCodes;
  return options.language ? [options.language] : [];
}
function transcriptionConfig(options) {
  var _a;
  const config = {};
  const languageCodes = resolvedLanguageCodes(options);
  if (languageCodes.length) config.language_codes = languageCodes;
  if ((_a = options.customVocabulary) == null ? void 0 : _a.length) config.custom_vocabulary = options.customVocabulary;
  if (options.wordTimestamps || options.diarization) {
    config.mode = {
      type: "verbatim",
      timestamp_granularities: ["word"],
      ...options.diarization ? { diarization_mode: "speaker" } : {}
    };
  } else {
    config.mode = options.mode ?? "verbatim";
  }
  return config;
}
function concatFrames(buffer) {
  if (!Array.isArray(buffer)) return buffer;
  if (buffer.length === 1) return buffer[0];
  const first = buffer[0];
  if (!first) throw new TypeError("buffer is empty");
  let samplesPerChannel = 0;
  for (const frame of buffer) {
    if (frame.sampleRate !== first.sampleRate) throw new TypeError("sample rate mismatch");
    if (frame.channels !== first.channels) throw new TypeError("channel count mismatch");
    samplesPerChannel += frame.samplesPerChannel;
  }
  const data = new Int16Array(samplesPerChannel * first.channels);
  let offset = 0;
  for (const frame of buffer) {
    data.set(frame.data, offset);
    offset += frame.data.length;
  }
  return new AudioFrame(data, first.sampleRate, first.channels, samplesPerChannel);
}
function resample(frame, sampleRate) {
  if (frame.sampleRate === sampleRate) return frame;
  const resampler = new AudioResampler(frame.sampleRate, sampleRate, frame.channels);
  const frames = [...resampler.push(frame), ...resampler.flush()];
  resampler.close();
  return concatFrames(frames);
}
function createWav(frame) {
  const header = Buffer.alloc(44);
  const byteRate = frame.sampleRate * frame.channels * 2;
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + frame.data.byteLength, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(frame.channels, 22);
  header.writeUInt32LE(frame.sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(frame.channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(frame.data.byteLength, 40);
  return Buffer.concat([
    header,
    Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength)
  ]);
}
function speechEventFromInteraction(interaction, options) {
  var _a, _b;
  const words = [];
  let detected;
  const content = ((_b = (_a = interaction.steps) == null ? void 0 : _a.at(-1)) == null ? void 0 : _b.content) ?? [];
  for (const item of content) {
    for (const annotation of item.annotations ?? []) {
      if (annotation.type !== "word_info" || !annotation.text) continue;
      detected ??= annotation.languageCode ?? annotation.language_code;
      const startTime = parseOffset(annotation.startOffset ?? annotation.start_offset);
      if (startTime === void 0) continue;
      words.push(
        createTimedString({
          text: annotation.text,
          startTime,
          endTime: parseOffset(annotation.endOffset ?? annotation.end_offset),
          speakerId: annotation.speaker
        })
      );
    }
  }
  const languageCodes = resolvedLanguageCodes(options);
  const starts = words.flatMap((word) => word.startTime === void 0 ? [] : [word.startTime]);
  const ends = words.flatMap((word) => word.endTime === void 0 ? [] : [word.endTime]);
  const speakers = new Set(words.flatMap((word) => word.speakerId ? [word.speakerId] : []));
  return {
    type: stt.SpeechEventType.FINAL_TRANSCRIPT,
    alternatives: [
      {
        language: normalizeLanguage(detected ?? languageCodes[0] ?? "en-US"),
        text: (interaction.outputText ?? interaction.output_text ?? "").trim(),
        confidence: 1,
        startTime: starts.length ? Math.min(...starts) : 0,
        endTime: ends.length ? Math.max(...ends) : 0,
        words: words.length ? words : void 0,
        speakerId: speakers.size === 1 ? [...speakers][0] : null
      }
    ]
  };
}
class SpeechStream extends stt.SpeechStream {
  label = "google.gemini.SpeechStream";
  #opts;
  #client;
  #logger = log();
  #unreportedAudio = 0;
  constructor(geminiSTT, opts, client, connOptions) {
    super(geminiSTT, opts.sampleRate, connOptions ?? DEFAULT_API_CONNECT_OPTIONS);
    this.#opts = opts;
    this.#client = client;
  }
  async run() {
    let session;
    let sendTask;
    const attemptAbort = new AbortController();
    let acceptSession = true;
    try {
      const client = await this.#client;
      let resolveReceive;
      let rejectReceive;
      const receiveDone = new Promise((resolve, reject) => {
        resolveReceive = resolve;
        rejectReceive = reject;
      });
      const state = this.#newTranscriptState();
      const connectTask = client.live.connect({
        model: this.#opts.model,
        config: this.#connectConfig(),
        callbacks: {
          onopen: () => {
          },
          onmessage: (message) => {
            try {
              this.#processMessage(message, state);
            } catch (error) {
              rejectReceive(error);
            }
          },
          onerror: (event) => {
            const error = event.error ?? event.message ?? event;
            this.#logger.warn(
              { [ATTR_ERROR_TYPE]: errorName(error), [ATTR_LK_ERROR]: String(error) },
              "Gemini STT connection failed"
            );
            rejectReceive(
              new APIConnectionError({
                message: `Gemini STT connection failed (${errorName(error)})`
              })
            );
          },
          onclose: (event) => {
            if (event.code === NORMAL_CLOSE_CODE) {
              this.#logger.debug(
                { [ATTR_LK_ERROR]: event.reason },
                "Gemini ASR session closed normally"
              );
              resolveReceive();
              return;
            }
            const error = new Error(event.reason || `WebSocket closed with code ${event.code}`);
            const durationClose = isSessionDurationClose(error);
            this.#logger[durationClose ? "debug" : "warn"](
              { [ATTR_ERROR_TYPE]: error.name, [ATTR_LK_ERROR]: String(error) },
              durationClose ? "Gemini ASR session reached its duration limit, reconnecting" : "Gemini ASR receive error"
            );
            rejectReceive(
              new APIStatusError({
                message: `Gemini STT request failed (${error.name})`,
                options: { statusCode: event.code, body: null, retryable: true }
              })
            );
          }
        }
      });
      void connectTask.then(async (connectedSession) => {
        if (!acceptSession) await connectedSession.close();
      }).catch(() => {
      });
      const connected = await Promise.race([
        connectTask.then((connectedSession) => ({ kind: "connected", connectedSession })),
        receiveDone.then(() => ({ kind: "closed" })),
        waitForAbort(this.abortSignal).then(() => ({ kind: "aborted" }))
      ]);
      if (connected.kind === "aborted") return;
      if (connected.kind === "closed") {
        throw new APIConnectionError({
          message: "Gemini STT connection closed before setup completed"
        });
      }
      session = connected.connectedSession;
      sendTask = this.#sendLoop(session, attemptAbort.signal);
      const first = await Promise.race([
        sendTask.then(() => "send"),
        receiveDone.then(() => "receive"),
        waitForAbort(this.abortSignal).then(() => "abort")
      ]);
      if (first === "send") {
        await Promise.race([
          receiveDone,
          new Promise((resolve) => setTimeout(resolve, FINALIZE_TIMEOUT)),
          waitForAbort(this.abortSignal)
        ]);
      }
    } catch (error) {
      if (this.abortSignal.aborted) return;
      if (error instanceof APIError) throw error;
      if (error instanceof GenAIAPIError) {
        const fields = { [ATTR_ERROR_TYPE]: errorName(error), [ATTR_LK_ERROR]: String(error) };
        this.#logger[isSessionDurationClose(error) ? "debug" : "warn"](
          fields,
          "Gemini STT request failed"
        );
        throw new APIStatusError({
          message: `Gemini STT request failed (${errorName(error)})`,
          options: { statusCode: Number(error.status) || -1, body: null }
        });
      }
      this.#logger[isSessionDurationClose(error) ? "debug" : "warn"](
        { [ATTR_ERROR_TYPE]: errorName(error), [ATTR_LK_ERROR]: String(error) },
        "Gemini STT connection failed"
      );
      throw new APIConnectionError({
        message: `Gemini STT connection failed (${errorName(error)})`
      });
    } finally {
      acceptSession = false;
      attemptAbort.abort();
      await (sendTask == null ? void 0 : sendTask.catch(() => {
      }));
      this.#reportUsage();
      await (session == null ? void 0 : session.close());
    }
  }
  #connectConfig() {
    var _a;
    return {
      responseModalities: [Modality.TEXT],
      inputAudioTranscription: {
        languageCodes: resolvedLanguageCodes(this.#opts),
        customVocabulary: ((_a = this.#opts.customVocabulary) == null ? void 0 : _a.length) ? this.#opts.customVocabulary : void 0,
        mode: this.#opts.mode === "smart" ? AudioTranscriptionConfigMode.SMART : this.#opts.mode === "verbatim" ? AudioTranscriptionConfigMode.VERBATIM : void 0
      }
    };
  }
  async #sendLoop(session, signal) {
    while (!signal.aborted) {
      let result;
      try {
        result = await this.input.next({ signal });
      } catch (error) {
        if (signal.aborted) return;
        throw error;
      }
      if (result.done) break;
      const data = result.value;
      if (data === SpeechStream.FLUSH_SENTINEL) continue;
      const bytes = Buffer.from(data.data.buffer, data.data.byteOffset, data.data.byteLength);
      if (!bytes.byteLength) continue;
      session.sendRealtimeInput({
        audio: {
          data: bytes.toString("base64"),
          mimeType: `audio/pcm;rate=${this.#opts.sampleRate}`
        }
      });
      this.#unreportedAudio += data.samplesPerChannel / data.sampleRate;
      if (this.#unreportedAudio >= MAX_UNREPORTED_AUDIO_IN_S) this.#reportUsage();
    }
    if (signal.aborted) return;
    try {
      session.sendRealtimeInput({ audioStreamEnd: true });
    } catch {
    }
  }
  #newTranscriptState() {
    const defaultLanguage = this.#opts.language ?? normalizeLanguage("en-US");
    return { defaultLanguage, language: defaultLanguage, pendingInterim: "", document: "" };
  }
  #processMessage(message, state) {
    var _a, _b;
    const serverContent = message.serverContent;
    if (!serverContent) return;
    const smart = this.#opts.mode === "smart";
    const interim = serverContent.interimInputTranscription;
    if (interim) {
      this.markProviderProgress();
      if (interim.languageCode) state.language = normalizeLanguage(interim.languageCode);
      const text = (_a = interim.text) == null ? void 0 : _a.trim();
      if (text) {
        state.pendingInterim = text;
        this.#send(stt.SpeechEventType.INTERIM_TRANSCRIPT, text, state.language);
      }
    }
    const transcription = serverContent.inputTranscription;
    if (transcription) {
      this.markProviderProgress();
      if (transcription.languageCode)
        state.language = normalizeLanguage(transcription.languageCode);
      let text = ((_b = transcription.text) == null ? void 0 : _b.trim()) ?? "";
      let metadata;
      if (smart) {
        metadata = { document: text };
        const previous = state.document;
        state.document = text;
        text = smartTurnText(previous, text);
        state.pendingInterim = "";
        if (!text && state.document !== previous) {
          this.#send(stt.SpeechEventType.INTERIM_TRANSCRIPT, "", state.language);
          this.#send(stt.SpeechEventType.FINAL_TRANSCRIPT, "", state.language, metadata);
          state.language = state.defaultLanguage;
        } else if (!text) {
          this.#send(stt.SpeechEventType.INTERIM_TRANSCRIPT, "", state.language);
        }
      }
      if (text) {
        state.pendingInterim = "";
        this.#send(stt.SpeechEventType.FINAL_TRANSCRIPT, text, state.language, metadata);
        state.language = state.defaultLanguage;
      }
    }
    if (serverContent.generationComplete || serverContent.turnComplete) {
      this.markProviderProgress();
      if (state.pendingInterim && !smart) {
        this.#send(stt.SpeechEventType.FINAL_TRANSCRIPT, state.pendingInterim, state.language);
      } else if (state.pendingInterim) {
        this.#send(stt.SpeechEventType.INTERIM_TRANSCRIPT, "", state.language);
      }
      state.pendingInterim = "";
      state.language = state.defaultLanguage;
    }
  }
  #send(type, text, language, metadata) {
    this.#put({
      type,
      alternatives: [{ language, text, confidence: 1, startTime: 0, endTime: 0, metadata }]
    });
    if (type === stt.SpeechEventType.FINAL_TRANSCRIPT) this.#reportUsage();
  }
  #reportUsage() {
    if (this.#unreportedAudio <= 0) return;
    this.#put({
      type: stt.SpeechEventType.RECOGNITION_USAGE,
      recognitionUsage: { audioDuration: this.#unreportedAudio }
    });
    this.#unreportedAudio = 0;
  }
  #put(event) {
    if (!this.queue.closed) this.queue.put(event);
  }
}
function providerStatus(error) {
  if (typeof error !== "object" || error === null) return void 0;
  const status = error.status ?? error.statusCode;
  const numeric = Number(status);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : void 0;
}
function errorName(error) {
  return error instanceof Error ? error.name : typeof error;
}
export {
  STT,
  isSessionDurationClose as _isSessionDurationClose,
  smartTurnText as _smartTurnText
};
