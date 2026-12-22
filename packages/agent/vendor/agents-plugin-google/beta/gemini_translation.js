import { GoogleGenAI, Modality } from "@google/genai";
import {
  AudioByteStream,
  DEFAULT_API_CONNECT_OPTIONS,
  beta,
  intervalForRetry,
  log,
  version,
  waitForAbort
} from "@livekit/agents";
import { AudioFrame, AudioResampler } from "@livekit/rtc-node";
import { readFile } from "node:fs/promises";
import { ReadableStream } from "node:stream/web";
const DEFAULT_MODEL = "gemini-3.5-live-translate-preview";
const DEFAULT_VERTEX_LOCATION = "global";
const DEFAULT_GEMINI_API_VERSION = "v1beta";
const DEFAULT_TRANSCRIPT_SEGMENT_TIMEOUT = 1e3;
const INPUT_AUDIO_SAMPLE_RATE = 16e3;
const OUTPUT_AUDIO_SAMPLE_RATE = 24e3;
const NORMAL_CLOSE_CODE = 1e3;
const TRAILING_PUNCTUATION = /^\s*[.?!…。？！؟।]+(?=\s|$)/u;
class AsyncQueue {
  #items = [];
  #waiters = [];
  #closed = false;
  get closed() {
    return this.#closed;
  }
  get empty() {
    return this.#items.length === 0;
  }
  put(item) {
    if (this.#closed) return;
    const waiter = this.#waiters.shift();
    if (waiter) waiter({ value: item, done: false });
    else this.#items.push(item);
  }
  async next(signal) {
    const item = this.#items.shift();
    if (item !== void 0) return { value: item, done: false };
    if (this.#closed) return { value: void 0, done: true };
    return await new Promise((resolve, reject) => {
      const waiter = (result) => {
        signal == null ? void 0 : signal.removeEventListener("abort", onAbort);
        resolve(result);
      };
      const onAbort = () => {
        const index = this.#waiters.indexOf(waiter);
        if (index !== -1) this.#waiters.splice(index, 1);
        reject((signal == null ? void 0 : signal.reason) ?? new Error("aborted"));
      };
      if (signal == null ? void 0 : signal.aborted) return onAbort();
      signal == null ? void 0 : signal.addEventListener("abort", onAbort, { once: true });
      this.#waiters.push(waiter);
    });
  }
  close() {
    if (this.#closed) return;
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) waiter({ value: void 0, done: true });
  }
}
class OutputBuffer {
  #items = [];
  #controller;
  #closed = false;
  stream = new ReadableStream(
    {
      pull: (controller) => {
        const item = this.#items.shift();
        if (item !== void 0) controller.enqueue(item);
        else if (this.#closed) controller.close();
        else this.#controller = controller;
      },
      cancel: () => {
        this.#closed = true;
        this.#items.length = 0;
        this.#controller = void 0;
      }
    },
    { highWaterMark: 0 }
  );
  put(item) {
    if (this.#closed) return;
    if (this.#controller) {
      const controller = this.#controller;
      this.#controller = void 0;
      controller.enqueue(item);
    } else {
      this.#items.push(item);
    }
  }
  clear() {
    this.#items.length = 0;
  }
  close() {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#controller) {
      this.#controller.close();
      this.#controller = void 0;
    }
  }
}
class TranscriptSegmenter {
  constructor(timeout, onText, onFinal) {
    this.timeout = timeout;
    this.onText = onText;
    this.onFinal = onFinal;
  }
  #timer;
  #language;
  #text = "";
  #quietEndedAt;
  push(text, language, finished) {
    if (!this.#timer && text) text = this.#stripTrailingPunctuation(text).trimStart();
    if (language) this.#language = language;
    if (text) {
      this.#text += text;
      this.onText(text, this.#text, this.#language);
      if (this.#timer) clearTimeout(this.#timer);
      this.#timer = setTimeout(() => {
        this.#quietEndedAt = Date.now();
        this.flush(true);
      }, this.timeout);
    }
    if (finished) this.flush();
  }
  #stripTrailingPunctuation(text) {
    const endedAt = this.#quietEndedAt;
    this.#quietEndedAt = void 0;
    if (endedAt === void 0 || Date.now() - endedAt > this.timeout) return text;
    return text.replace(TRAILING_PUNCTUATION, "");
  }
  flush(quiet = false) {
    if (!quiet) this.#quietEndedAt = void 0;
    if (!this.#timer) return;
    clearTimeout(this.#timer);
    this.#timer = void 0;
    const text = this.#text;
    const language = this.#language;
    this.#text = "";
    this.#language = void 0;
    this.onFinal(text, language);
  }
}
class GeminiTranslationModel extends beta.translation.TranslationModel {
  #opts;
  constructor(options) {
    const inputAudioTranscription = options.inputAudioTranscription === void 0 ? {} : options.inputAudioTranscription;
    const outputAudioTranscription = options.outputAudioTranscription === void 0 ? {} : options.outputAudioTranscription;
    super({
      capabilities: new beta.translation.TranslationCapabilities({
        inputTranscription: inputAudioTranscription !== null,
        outputTranscription: outputAudioTranscription !== null,
        retargetable: true
      }),
      targetLanguage: options.targetLanguage
    });
    this.#opts = {
      ...options,
      model: options.model ?? DEFAULT_MODEL,
      echoTargetLanguage: options.echoTargetLanguage ?? false,
      inputAudioTranscription,
      outputAudioTranscription,
      transcriptSegmentTimeout: options.transcriptSegmentTimeout ?? DEFAULT_TRANSCRIPT_SEGMENT_TIMEOUT,
      connOptions: options.connOptions ?? DEFAULT_API_CONNECT_OPTIONS
    };
  }
  get model() {
    return this.#opts.model;
  }
  get provider() {
    return this.#resolveVertex() ? "Vertex AI" : "Gemini";
  }
  updateOptions(options) {
    super.updateOptions(options);
    this.#opts.targetLanguage = options.targetLanguage;
  }
  session() {
    return new GeminiTranslationSession(this, { ...this.#opts });
  }
  async close() {
  }
  #resolveVertex() {
    if (this.#opts.vertexai !== void 0) return this.#opts.vertexai;
    const envVertex = process.env.GOOGLE_GENAI_USE_VERTEXAI;
    if (envVertex !== void 0) return ["true", "1"].includes(envVertex.toLowerCase());
    if (this.#opts.apiKey !== void 0) return false;
    if (this.#opts.credentials || this.#opts.credentialsPath || this.#opts.project || this.#opts.location) {
      return true;
    }
    return void 0;
  }
}
class GeminiTranslationSession extends beta.translation.TranslationModelSession {
  #model;
  #opts;
  #logger = log();
  #messages = new AsyncQueue();
  #audio = new OutputBuffer();
  #byteStream = new AudioByteStream(INPUT_AUDIO_SAMPLE_RATE, 1);
  #inputSegmenter;
  #outputSegmenter;
  #inputResampler;
  #inputRate;
  #speaking = false;
  #closing = false;
  #closed = false;
  #restart = new AbortController();
  #shutdown = new AbortController();
  #numRetries = 0;
  #outputLanguage;
  #unsentAudio;
  #mainTask;
  constructor(model, opts) {
    super(model);
    this.#model = model;
    this.#opts = opts;
    this.#outputLanguage = opts.targetLanguage;
    this.#inputSegmenter = new TranscriptSegmenter(
      opts.transcriptSegmentTimeout,
      (_delta, text, language) => this.emit("input_transcript", { text, isFinal: false, language }),
      (text, language) => this.emit("input_transcript", { text, isFinal: true, language })
    );
    this.#outputSegmenter = new TranscriptSegmenter(
      opts.transcriptSegmentTimeout,
      (delta, _text, language) => this.emit("output_transcript", {
        text: delta,
        isFinal: false,
        language: language ?? this.#outputLanguage
      }),
      (_text, language) => this.emit("output_transcript", {
        text: "",
        isFinal: true,
        language: language ?? this.#outputLanguage
      })
    );
    this.#mainTask = this.#mainLoop();
  }
  get audioStream() {
    return this.#audio.stream;
  }
  pushAudio(frame) {
    for (const output of this.#resample(frame)) this.#writeAudio(output.data);
  }
  clearAudio() {
    this.#audio.clear();
  }
  updateOptions(options) {
    if (options.targetLanguage === this.#opts.targetLanguage) return;
    this.#opts.targetLanguage = options.targetLanguage;
    this.#restart.abort(new Error("translation target changed"));
  }
  async close() {
    if (!this.#closing) {
      this.#closing = true;
      this.#flushInputAudio();
      this.#messages.close();
      this.#shutdown.abort(new Error("translation session closed"));
    }
    await this.#mainTask.catch(() => {
    });
  }
  async #createClient() {
    var _a, _b;
    let vertexai = this.#opts.vertexai;
    if (vertexai === void 0) {
      const envVertex = process.env.GOOGLE_GENAI_USE_VERTEXAI;
      if (envVertex !== void 0) vertexai = ["true", "1"].includes(envVertex.toLowerCase());
      else if (this.#opts.apiKey !== void 0) vertexai = false;
      else if (this.#opts.credentials || this.#opts.credentialsPath || this.#opts.project || this.#opts.location) {
        vertexai = true;
      }
    }
    let credentials;
    let project = this.#opts.project;
    if (vertexai && this.#opts.credentials) {
      credentials = typeof this.#opts.credentials === "string" ? JSON.parse(this.#opts.credentials) : this.#opts.credentials;
      if (!project && "project_id" in credentials)
        project = credentials.project_id;
    } else if (vertexai && this.#opts.credentialsPath) {
      credentials = JSON.parse(await readFile(this.#opts.credentialsPath, "utf8"));
      if (!project && "project_id" in credentials)
        project = credentials.project_id;
    }
    const headers = { ...(_a = this.#opts.httpOptions) == null ? void 0 : _a.headers };
    headers["x-goog-api-client"] = `livekit-agents/${version}`;
    const httpOptions = {
      ...this.#opts.httpOptions,
      timeout: ((_b = this.#opts.httpOptions) == null ? void 0 : _b.timeout) ?? this.#opts.connOptions.timeoutMs,
      headers
    };
    if (!vertexai && !httpOptions.apiVersion) {
      httpOptions.apiVersion = Reflect.get(process.env, "GOOGLE_GENAI_API_VERSION") ? void 0 : DEFAULT_GEMINI_API_VERSION;
    }
    const clientOptions = { apiKey: this.#opts.apiKey, httpOptions };
    if (vertexai !== void 0) clientOptions.enterprise = vertexai;
    if (vertexai) {
      clientOptions.project = project;
      clientOptions.location = this.#opts.location ?? DEFAULT_VERTEX_LOCATION;
      if (credentials) {
        clientOptions.googleAuthOptions = {
          credentials,
          scopes: ["https://www.googleapis.com/auth/cloud-platform"]
        };
      }
    }
    return new GoogleGenAI(clientOptions);
  }
  #connectConfig() {
    return {
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription: this.#opts.inputAudioTranscription ?? void 0,
      outputAudioTranscription: this.#opts.outputAudioTranscription ?? void 0,
      translationConfig: {
        targetLanguageCode: this.#opts.targetLanguage,
        echoTargetLanguage: this.#opts.echoTargetLanguage
      }
    };
  }
  async #mainLoop() {
    const client = await this.#createClient().catch((error) => {
      this.#emitError(asError(error), false);
      return void 0;
    });
    if (!client) {
      this.#audio.close();
      return;
    }
    try {
      while (!this.#closed) {
        if (this.#messages.closed && this.#messages.empty && !this.#unsentAudio) break;
        const restart = this.#restart;
        let connected = false;
        try {
          const language = this.#opts.targetLanguage;
          await this.#runConnection(client, restart.signal, () => {
            connected = true;
            this.#outputLanguage = language;
          });
          if (restart.signal.aborted) this.#restart = new AbortController();
          if (!this.#closing) continue;
        } catch (error) {
          if (this.#closing) break;
          const err = asError(error);
          if (!connected && isSetupError(err) || this.#opts.connOptions.maxRetry === 0 || this.#numRetries === this.#opts.connOptions.maxRetry) {
            this.#emitError(err, false);
            break;
          }
          this.#emitError(err, true);
          const delay = intervalForRetry(this.#opts.connOptions, this.#numRetries++);
          this.#logger.warn({ error: err, delay }, "Gemini Live translation failed, retrying");
          await new Promise((resolve) => setTimeout(resolve, delay));
        } finally {
          this.#inputSegmenter.flush();
          this.#outputSegmenter.flush();
          this.#endOutputSpeech();
        }
      }
    } finally {
      this.#closed = true;
      this.#audio.close();
    }
  }
  async #runConnection(client, restart, onConnected) {
    let settleReceive;
    let rejectReceive;
    let goAway = false;
    const receiveDone = new Promise((resolve, reject) => {
      settleReceive = resolve;
      rejectReceive = reject;
    });
    receiveDone.catch(() => {
    });
    const connectTimeout = new AbortController();
    const timer = setTimeout(
      () => connectTimeout.abort(new Error("Gemini Live connection timed out")),
      this.#opts.connOptions.timeoutMs
    );
    const connecting = client.live.connect({
      model: this.#opts.model,
      config: this.#connectConfig(),
      callbacks: {
        onopen: () => {
        },
        onmessage: (message) => {
          this.#numRetries = 0;
          if (message.serverContent) this.#handleServerContent(message.serverContent);
          if (message.goAway) {
            goAway = true;
            settleReceive();
          }
        },
        onerror: (event) => rejectReceive(event.error ?? new Error(event.message)),
        onclose: (event) => {
          if (this.#closing || goAway || event.code === NORMAL_CLOSE_CODE) settleReceive();
          else rejectReceive(closeError(event));
        }
      }
    });
    const timedOut = waitForAbort(connectTimeout.signal).then(() => "timeout");
    const shutdown = waitForAbort(this.#shutdown.signal).then(() => "shutdown");
    const stopForRestart = waitForAbort(restart).then(() => "restart");
    let session;
    try {
      const first = await Promise.race([
        connecting.then((s) => ({ session: s })),
        receiveDone.then(() => "closed"),
        timedOut,
        shutdown,
        stopForRestart
      ]);
      if (typeof first === "string") {
        connecting.then((s) => s.close()).catch(() => {
        });
        if (first === "timeout") throw connectTimeout.signal.reason;
        if (first === "closed") throw new Error("Gemini Live connection closed during setup");
        if (first === "shutdown") throw this.#shutdown.signal.reason;
        return;
      }
      session = first.session;
    } finally {
      clearTimeout(timer);
    }
    onConnected();
    const attempt = new AbortController();
    const send = this.#sendLoop(session, attempt.signal).then(() => "send");
    try {
      const first = await Promise.race([
        send,
        receiveDone.then(() => "receive"),
        stopForRestart
      ]);
      if (first === "receive") await receiveDone;
    } finally {
      attempt.abort(new Error("connection replaced"));
      await send.catch(() => {
      });
      await session.close();
    }
  }
  async #sendLoop(session, signal) {
    if (this.#unsentAudio) {
      const audio = this.#unsentAudio;
      this.#unsentAudio = void 0;
      this.#sendOrKeep(session, audio);
    }
    while (!signal.aborted) {
      const next = await this.#messages.next(signal);
      if (next.done) return;
      this.#sendOrKeep(session, next.value);
    }
  }
  #sendOrKeep(session, audio) {
    try {
      session.sendRealtimeInput({ audio });
    } catch (error) {
      this.#unsentAudio = audio;
      throw error;
    }
  }
  #handleServerContent(content) {
    var _a, _b;
    for (const part of ((_a = content.modelTurn) == null ? void 0 : _a.parts) ?? []) {
      if ((_b = part.inlineData) == null ? void 0 : _b.data) this.#handleOutputAudio(part.inlineData.data);
    }
    if (content.inputTranscription) {
      const transcript = content.inputTranscription;
      this.#inputSegmenter.push(
        transcript.text ?? "",
        transcript.languageCode,
        Boolean(transcript.finished)
      );
    }
    if (content.outputTranscription) {
      const transcript = content.outputTranscription;
      this.#outputSegmenter.push(
        transcript.text ?? "",
        transcript.languageCode,
        Boolean(transcript.finished)
      );
    }
    if (content.generationComplete || content.turnComplete) this.#endOutputSpeech();
  }
  #handleOutputAudio(encoded) {
    const bytes = Buffer.from(encoded, "base64");
    const samples = Math.floor(bytes.byteLength / 2);
    if (!samples) return;
    const data = new Int16Array(bytes.buffer, bytes.byteOffset, samples);
    const copy = new Int16Array(data);
    this.#audio.put({
      frame: new AudioFrame(copy, OUTPUT_AUDIO_SAMPLE_RATE, 1, samples),
      language: this.#outputLanguage
    });
    this.#speaking = true;
  }
  #endOutputSpeech() {
    if (!this.#speaking) return;
    this.#speaking = false;
    this.#audio.put(new beta.translation.OutputSpeechStopped());
  }
  *#resample(frame) {
    if (this.#inputResampler && frame.sampleRate !== this.#inputRate) {
      yield* this.#inputResampler.flush();
      this.#inputResampler = void 0;
      this.#inputRate = void 0;
    }
    const mono = downmixToMono(frame);
    if (!this.#inputResampler && mono.sampleRate !== INPUT_AUDIO_SAMPLE_RATE) {
      this.#inputResampler = new AudioResampler(mono.sampleRate, INPUT_AUDIO_SAMPLE_RATE, 1);
      this.#inputRate = mono.sampleRate;
    }
    if (this.#inputResampler) yield* this.#inputResampler.push(mono);
    else yield mono;
  }
  #writeAudio(data) {
    for (const frame of this.#byteStream.write(data)) {
      const bytes = Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
      this.#messages.put({
        data: bytes.toString("base64"),
        mimeType: `audio/pcm;rate=${INPUT_AUDIO_SAMPLE_RATE}`
      });
    }
  }
  #flushInputAudio() {
    if (this.#inputResampler) {
      for (const frame of this.#inputResampler.flush()) this.#writeAudio(frame.data);
      this.#inputResampler = void 0;
      this.#inputRate = void 0;
    }
    for (const frame of this.#byteStream.flush()) {
      const bytes = Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
      this.#messages.put({
        data: bytes.toString("base64"),
        mimeType: `audio/pcm;rate=${INPUT_AUDIO_SAMPLE_RATE}`
      });
    }
  }
  #emitError(error, recoverable) {
    if (this.listenerCount("error") === 0) return;
    this.emit("error", {
      type: "translation_model_error",
      timestamp: Date.now(),
      label: this.#model.label,
      error,
      recoverable
    });
  }
}
function downmixToMono(frame) {
  const channels = frame.channels;
  if (channels <= 1) return frame;
  const mono = new Int16Array(frame.samplesPerChannel);
  for (let i = 0; i < mono.length; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += frame.data[i * channels + c];
    mono[i] = Math.round(sum / channels);
  }
  return new AudioFrame(mono, frame.sampleRate, 1, frame.samplesPerChannel);
}
function closeError(event) {
  const error = new Error(event.reason || `WebSocket closed with code ${event.code}`);
  error.status = event.code;
  return error;
}
function asError(error) {
  return error instanceof Error ? error : new Error(String(error));
}
function isSetupError(error) {
  const status = Number(
    error.status ?? error.code ?? -1
  );
  if ([429, 499].includes(status)) return false;
  if ([1007, 1008].includes(status)) return true;
  if (status >= 400 && status < 500) return true;
  return error instanceof TypeError || error instanceof SyntaxError;
}
export {
  GeminiTranslationModel,
  GeminiTranslationSession,
  isSetupError as _isSetupError
};
