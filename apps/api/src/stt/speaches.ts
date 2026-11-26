import { config } from '../config.js';
import { encodeWav } from './audio.js';
import type { ProviderStatus, SttProvider, TranscribeOptions } from './types.js';

/**
 * Self-hosted faster-whisper behind the OpenAI-compatible Speaches API.
 *   docker run -p 8000:8000 ghcr.io/speaches-ai/speaches:latest-cpu
 * Same protocol as the local provider, so switching is one env var.
 */
class SpeachesProvider implements SttProvider {
  readonly name = 'speaches';
  readonly model = config.stt.speachesModel;

  private state: ProviderStatus['state'] = 'idle';
  private detail = '';
  private loadPromise: Promise<void> | null = null;

  status(): ProviderStatus {
    return { name: this.name, model: this.model, state: this.state, detail: this.detail || undefined };
  }

  init(): Promise<void> {
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      this.state = 'loading';
      try {
        const res = await fetch(`${config.stt.speachesUrl}/v1/models`, {
          signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) throw new Error(`sidecar answered ${res.status}`);
        this.state = 'ready';
        this.detail = config.stt.speachesUrl;
        console.log(`[stt] speaches sidecar ready at ${config.stt.speachesUrl}`);
      } catch (err: any) {
        this.state = 'error';
        this.detail = err?.message ?? String(err);
        console.error('[stt] speaches sidecar unreachable:', this.detail);
      }
    })();
    return this.loadPromise;
  }

  async transcribe(pcm: Int16Array, opts: TranscribeOptions): Promise<string> {
    if (this.state !== 'ready') await this.init();
    if (this.state !== 'ready') throw new Error(`STT sidecar unavailable: ${this.detail}`);

    const form = new FormData();
    form.append('file', new Blob([encodeWav(pcm)], { type: 'audio/wav' }), 'chunk.wav');
    form.append('model', this.model);
    form.append('response_format', 'json');
    form.append('temperature', '0');
    if (opts.language !== 'auto') form.append('language', opts.language);

    const res = await fetch(`${config.stt.speachesUrl}/v1/audio/transcriptions`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`transcription failed: ${res.status} ${await res.text()}`);
    const json = (await res.json()) as { text?: string };
    return String(json.text ?? '').trim();
  }

  async dispose(): Promise<void> {
    this.state = 'idle';
    this.loadPromise = null;
  }
}

export const speaches = new SpeachesProvider();
