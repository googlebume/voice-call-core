import type * as types from '@google/genai';
import { type APIConnectOptions, beta } from '@livekit/agents';
import { AudioFrame } from '@livekit/rtc-node';
import { ReadableStream } from 'node:stream/web';
export type GeminiTranslationModels = 'gemini-3.5-live-translate-preview' | 'gemini-4-live-translate';
export interface GeminiTranslationOptions {
    targetLanguage: string;
    model?: GeminiTranslationModels | string;
    echoTargetLanguage?: boolean;
    inputAudioTranscription?: types.AudioTranscriptionConfig | null;
    outputAudioTranscription?: types.AudioTranscriptionConfig | null;
    apiKey?: string;
    vertexai?: boolean;
    credentials?: object | string;
    credentialsPath?: string;
    project?: string;
    location?: string;
    httpOptions?: types.HttpOptions;
    transcriptSegmentTimeout?: number;
    connOptions?: APIConnectOptions;
}
interface ResolvedOptions extends Required<Pick<GeminiTranslationOptions, 'targetLanguage'>> {
    model: string;
    echoTargetLanguage: boolean;
    inputAudioTranscription: types.AudioTranscriptionConfig | null;
    outputAudioTranscription: types.AudioTranscriptionConfig | null;
    apiKey?: string;
    vertexai?: boolean;
    credentials?: object | string;
    credentialsPath?: string;
    project?: string;
    location?: string;
    httpOptions?: types.HttpOptions;
    transcriptSegmentTimeout: number;
    connOptions: APIConnectOptions;
}
export declare class GeminiTranslationModel extends beta.translation.TranslationModel {
    #private;
    constructor(options: GeminiTranslationOptions);
    get model(): string;
    get provider(): string;
    updateOptions(options: {
        targetLanguage: string;
    }): void;
    session(): GeminiTranslationSession;
    close(): Promise<void>;
}
export declare class GeminiTranslationSession extends beta.translation.TranslationModelSession {
    #private;
    constructor(model: GeminiTranslationModel, opts: ResolvedOptions);
    get audioStream(): ReadableStream<beta.translation.TranslatedAudioFrame | beta.translation.OutputSpeechStopped>;
    pushAudio(frame: AudioFrame): void;
    clearAudio(): void;
    updateOptions(options: {
        targetLanguage: string;
    }): void;
    close(): Promise<void>;
}
declare function isSetupError(error: Error): boolean;
export { isSetupError as _isSetupError };
