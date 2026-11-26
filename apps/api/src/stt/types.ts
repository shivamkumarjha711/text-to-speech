export type LanguageHint = 'auto' | 'hi' | 'en';

export interface TranscribeOptions {
  /** Whisper language hint; 'auto' lets the model detect per window. */
  language: LanguageHint;
  /**
   * 'partial' is a throw-away hypothesis (safe to drop under rate limits),
   * 'final' is text that will be written to the database.
   */
  kind?: 'partial' | 'final';
}

export interface ProviderStatus {
  name: string;
  model: string;
  state: 'idle' | 'loading' | 'ready' | 'error';
  detail?: string;
}

export interface SttProvider {
  readonly name: string;
  readonly model: string;
  /** Providers that bill/limit per request can ask for less frequent partials. */
  readonly partialIntervalMs?: number;
  /** Load weights / verify the sidecar. Safe to call more than once. */
  init(): Promise<void>;
  status(): ProviderStatus;
  /** Transcribe a mono 16 kHz PCM window. Throws when not ready. */
  transcribe(pcm: Int16Array, opts: TranscribeOptions): Promise<string>;
  dispose(): Promise<void>;
}
