import fs from 'node:fs';
import path from 'node:path';
import { config, MODEL_CACHE } from '../config.js';
import { pcm16ToFloat32, SAMPLE_RATE } from './audio.js';
import type { ProviderStatus, SttProvider, TranscribeOptions } from './types.js';

/**
 * In-process Whisper via transformers.js (ONNX runtime, CPU).
 * No API key, no external service, no Python — the model is downloaded once
 * into .cache/transformers and then runs fully offline.
 */
class LocalWhisperProvider implements SttProvider {
  readonly name = 'local-whisper';
  readonly model = config.stt.model;

  private state: ProviderStatus['state'] = 'idle';
  private detail = '';
  private loadPromise: Promise<void> | null = null;
  private asr: any = null;

  status(): ProviderStatus {
    return { name: this.name, model: this.model, state: this.state, detail: this.detail || undefined };
  }

  init(): Promise<void> {
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = this.load();
    return this.loadPromise;
  }

  private async load(): Promise<void> {
    this.state = 'loading';
    fs.mkdirSync(MODEL_CACHE, { recursive: true });
    try {
      const tf: any = await import('@huggingface/transformers');
      const env = tf.env;
      env.cacheDir = MODEL_CACHE;
      env.allowLocalModels = false;

      const dtypes = [config.stt.dtype, 'fp32'].filter((d, i, a) => a.indexOf(d) === i);
      let lastError: unknown = null;
      for (const dtype of dtypes) {
        try {
          this.asr = await tf.pipeline('automatic-speech-recognition', this.model, { dtype, device: 'cpu' });
          this.detail = `dtype=${dtype}`;
          break;
        } catch (err) {
          lastError = err;
        }
      }
      if (!this.asr) throw lastError ?? new Error('pipeline failed to load');

      // Warm up so the first real utterance isn't 3x slower than the rest.
      const warm = new Float32Array(SAMPLE_RATE / 2);
      await this.run(warm, 'auto');
      this.state = 'ready';
      this.detail = `${this.detail} · ready`;
      console.log(`[stt] local model ready: ${this.model} (${this.detail})`);
    } catch (err: any) {
      this.state = 'error';
      this.detail = err?.message ?? String(err);
      console.error(`[stt] local model failed to load (${path.basename(MODEL_CACHE)}):`, err);
      throw err;
    }
  }

  private async run(audio: Float32Array, language: TranscribeOptions['language']): Promise<string> {
    const options: Record<string, unknown> = {
      task: 'transcribe',
      chunk_length_s: 30,
      stride_length_s: 5,
      return_timestamps: false,
    };
    if (language !== 'auto') options.language = language;
    const result = await this.asr(audio, options);
    const text = Array.isArray(result) ? result.map((r: any) => r.text).join(' ') : result?.text;
    return String(text ?? '').trim();
  }

  async transcribe(pcm: Int16Array, opts: TranscribeOptions): Promise<string> {
    if (this.state !== 'ready' || !this.asr) {
      await this.init();
    }
    if (this.state !== 'ready') throw new Error(`STT model unavailable: ${this.detail}`);
    const audio = pcm16ToFloat32(pcm);
    if (audio.length < SAMPLE_RATE * 0.2) return '';
    return this.run(audio, opts.language);
  }

  async dispose(): Promise<void> {
    await this.asr?.dispose?.().catch?.(() => undefined);
    this.asr = null;
    this.state = 'idle';
    this.loadPromise = null;
  }
}

export const localWhisper = new LocalWhisperProvider();
