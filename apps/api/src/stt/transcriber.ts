import { config } from '../config.js';
import { concatPcm, msToSamples, rmsOf, SAMPLE_RATE, tailSamples } from './audio.js';
import type { LanguageHint, SttProvider } from './types.js';

export interface PartialEvent {
  text: string;
  startMs: number;
  endMs: number;
}

export interface FinalEvent {
  text: string;
  startMs: number;
  endMs: number;
  seq: number;
  decodeMs: number;
  rtf: number;
}

export interface TranscriberHooks {
  onPartial(event: PartialEvent): void;
  onFinal(event: FinalEvent): Promise<void> | void;
  onError(error: Error): void;
}

export interface TranscriberStats {
  elapsedMs: number;
  speechMs: number;
  decodes: number;
  decodeMs: number;
  rtf: number;
  segments: number;
  droppedPartials: number;
}

/**
 * Turns a stream of 16 kHz PCM frames into finalized utterances using
 * energy VAD + overlapping window re-decoding:
 *
 *   - frames are buffered while the user speaks
 *   - every PARTIAL_INTERVAL the trailing window is re-decoded for a volatile result
 *   - SILENCE_MS of quiet (or MAX_UTTERANCE_MS of speech) locks in a final segment
 *
 * Only finals are persisted, so the database never sees flickering text.
 */
export class LiveTranscriber {
  private utterance: Int16Array[] = [];
  private utteranceStartMs = 0;
  private preroll: Int16Array[] = [];
  private elapsedMs = 0;
  private speechMs = 0;
  private speaking = false;
  private lastVoiceAt = 0;
  private lastPartialAt = 0;
  private seq = 0;
  private partialGeneration = 0;
  private pending = 0;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  private failed = false;

  private stats: TranscriberStats = {
    elapsedMs: 0,
    speechMs: 0,
    decodes: 0,
    decodeMs: 0,
    rtf: 0,
    segments: 0,
    droppedPartials: 0,
  };

  constructor(
    private readonly provider: SttProvider,
    private language: LanguageHint,
    private readonly hooks: TranscriberHooks,
  ) {}

  setLanguage(language: LanguageHint) {
    this.language = language;
  }

  get durationMs() {
    return Math.round(this.elapsedMs);
  }

  get speakingNow() {
    return this.speaking;
  }

  getStats(): TranscriberStats {
    return { ...this.stats, elapsedMs: Math.round(this.elapsedMs), speechMs: Math.round(this.stats.speechMs) };
  }

  pushFrame(pcm: Int16Array) {
    if (this.closed || pcm.length === 0) return;

    const settings = config.streaming;
    const frameMs = (pcm.length / SAMPLE_RATE) * 1000;
    const frameStart = this.elapsedMs;
    this.elapsedMs += frameMs;
    this.stats.elapsedMs = this.elapsedMs;

    const voiced = rmsOf(pcm) >= settings.vadThreshold;

    if (!this.speaking) {
      this.preroll.push(pcm);
      if (this.preroll.length > settings.prerollFrames) this.preroll.shift();
      if (!voiced) return;

      this.speaking = true;
      this.utterance = [...this.preroll];
      this.utteranceStartMs = Math.max(0, frameStart - frameMs * (this.preroll.length - 1));
      this.lastVoiceAt = this.elapsedMs;
      this.lastPartialAt = this.elapsedMs;
      this.addSpeech(frameMs);
      return;
    }

    this.utterance.push(pcm);
    if (voiced) {
      this.lastVoiceAt = this.elapsedMs;
      this.addSpeech(frameMs);
    }

    const bufferedMs = this.bufferedMs();
    if (this.elapsedMs - this.lastVoiceAt >= settings.silenceMs) {
      this.finalize('silence');
      return;
    }
    if (bufferedMs >= settings.maxUtteranceMs) {
      this.finalize('max-length');
      return;
    }
    const partialEvery = this.provider.partialIntervalMs ?? settings.partialIntervalMs;
    if (this.elapsedMs - this.lastPartialAt >= partialEvery) {
      this.lastPartialAt = this.elapsedMs;
      this.schedulePartial();
    }
  }

  /** Flush whatever is buffered, wait for in-flight decodes, then stop accepting audio. */
  async stop(): Promise<void> {
    if (this.speaking) this.finalize('stopped');
    this.closed = true;
    this.partialGeneration++;
    await this.queue;
  }

  private addSpeech(frameMs: number) {
    // speechMs resets per utterance (used for the min-speech gate); the stats
    // copy must accumulate across the whole session.
    this.speechMs += frameMs;
    this.stats.speechMs += frameMs;
  }

  private bufferedMs(): number {
    let samples = 0;
    for (const c of this.utterance) samples += c.length;
    return (samples / SAMPLE_RATE) * 1000;
  }

  private finalize(reason: 'silence' | 'max-length' | 'stopped') {
    if (!this.speaking) return;

    const settings = config.streaming;
    const audio = concatPcm(this.utterance);
    const startMs = Math.round(this.utteranceStartMs);
    const endMs = Math.round(this.elapsedMs);
    const speechMs = this.speechMs;
    const carryOver = reason === 'max-length' ? this.utterance.slice(-5) : [];

    this.utterance = [];
    this.speaking = false;
    this.speechMs = 0;
    this.preroll = carryOver;
    this.partialGeneration++;

    if (speechMs < settings.minSpeechMs) return;

    const seq = this.seq++;
    this.enqueue(async () => {
      const startedAt = performance.now();
      const text = await this.provider.transcribe(audio, { language: this.language, kind: 'final' });
      const decodeMs = Math.round(performance.now() - startedAt);
      const audioMs = (audio.length / SAMPLE_RATE) * 1000;
      this.trackDecode(decodeMs, audioMs);

      const clean = text.trim();
      if (!clean) return;
      this.stats.segments++;
      await this.hooks.onFinal({
        text: clean,
        startMs,
        endMs,
        seq,
        decodeMs,
        rtf: audioMs > 0 ? decodeMs / audioMs : 0,
      });
    });
  }

  private schedulePartial() {
    // Backpressure: if inference is already behind, skip this partial rather
    // than queueing audio that will be out of date by the time it is decoded.
    if (this.pending >= 2) {
      this.stats.droppedPartials++;
      return;
    }

    const windowMs = Math.min(config.streaming.partialWindowMs, this.bufferedMs());
    if (windowMs < 400) return;

    const windowPcm = tailSamples(concatPcm(this.utterance), msToSamples(windowMs));
    const startMs = Math.round(Math.max(0, this.elapsedMs - windowMs));
    const generation = ++this.partialGeneration;

    this.enqueue(async () => {
      const startedAt = performance.now();
      const text = await this.provider.transcribe(windowPcm, { language: this.language, kind: 'partial' });
      this.trackDecode(performance.now() - startedAt, windowMs);

      // A newer partial or a final has landed since this decode started.
      if (generation !== this.partialGeneration || this.closed) return;
      const clean = text.trim();
      if (!clean) return;
      this.hooks.onPartial({ text: clean, startMs, endMs: Math.round(this.elapsedMs) });
    });
  }

  private enqueue(job: () => Promise<void>) {
    this.pending++;
    this.queue = this.queue
      .then(job)
      .catch((err) => {
        if (this.failed) return;
        this.failed = true;
        this.hooks.onError(err instanceof Error ? err : new Error(String(err)));
      })
      .finally(() => {
        this.pending--;
      });
  }

  private trackDecode(decodeMs: number, audioMs: number) {
    this.stats.decodes++;
    this.stats.decodeMs += decodeMs;
    this.stats.rtf = audioMs > 0 ? decodeMs / audioMs : 0;
  }
}
