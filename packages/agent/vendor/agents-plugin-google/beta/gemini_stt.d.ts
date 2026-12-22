import type * as types from '@google/genai';
import { type APIConnectOptions, stt } from '@livekit/agents';
import { AudioFrame } from '@livekit/rtc-node';
/** Gemini transcription models supported by Gemini STT. @public */
export type GeminiSTTModels = 'gemini-transcribe-live-1' | 'gemini-transcribe-1' | 'gemini-3.5-transcribe-live';
/** Gemini transcription behavior. @public */
export type TranscriptionMode = 'verbatim' | 'smart';
export interface STTOptions {
    model: GeminiSTTModels | string;
    language: string | null;
    languageCodes?: string[];
    customVocabulary?: string[];
    mode?: TranscriptionMode;
    wordTimestamps: boolean;
    diarization: boolean;
    sampleRate: number;
    apiKey?: string;
    vertexai?: boolean;
    credentials?: object | string;
    credentialsPath?: string;
    project?: string;
    location?: string;
    httpOptions?: types.HttpOptions;
}
declare function isSessionDurationClose(error: unknown): boolean;
declare function smartTurnText(previous: string, document: string): string;
export declare class STT extends stt.STT {
    #private;
    readonly label = "google.gemini.STT";
    constructor({ model, language, languageCodes, customVocabulary, mode, wordTimestamps, diarization, sampleRate, apiKey, vertexai, credentials, credentialsPath, project, location, httpOptions, }?: Partial<STTOptions>);
    get model(): string;
    get provider(): string;
    protected _recognize(buffer: AudioFrame | AudioFrame[], abortSignal?: AbortSignal): Promise<stt.SpeechEvent>;
    stream(options?: {
        language?: string;
        connOptions?: APIConnectOptions;
    }): stt.SpeechStream;
    close(): Promise<void>;
}
export { isSessionDurationClose as _isSessionDurationClose, smartTurnText as _smartTurnText };
