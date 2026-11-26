import { config } from '../config.js';
import { encodeWav, SAMPLE_RATE } from './audio.js';
import type { ProviderStatus, SttProvider, TranscribeOptions } from './types.js';

/**
 * Google Gemini "free tier" transcription.
 *
 * Each finalized utterance (already cut out by the local VAD) is sent as a
 * 16 kHz mono WAV via inline base64 to `gemini-3.5-transcribe`. The free tier
 * needs no billing account, has no API-SDK dependency and handles code-mixed
 * Hindi + English without a language hint.
 *
 * Free-tier requests are rate limited (order of a few requests per minute), so
 * this provider serialises calls, spaces them out (`GOOGLE_MIN_INTERVAL_MS`),
 * backs off on 429/503 and drops *partial* hypotheses instead of failing the
 * session. Finals are retried harder and only then reported as an error.
 */

const LANG_CODE: Record<string, string> = { hi: 'hi-IN', en: 'en-IN' };

interface GeminiPart {
  text?: string;
}

interface GeminiResponse {
  candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  error?: { message?: string; status?: string; details?: { retryDelay?: string }[] };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class GoogleGeminiProvider implements SttProvider {
  readonly name = 'google-gemini';
  readonly model = config.stt.google.model;
  /** Gemini free tier is slow to answer; decoding every 1.2 s would burn quota. */
  readonly partialIntervalMs = config.stt.google.partialIntervalMs;

  private state: ProviderStatus['state'] = 'idle';
  private detail = '';
  private initPromise: Promise<void> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private lastRequestAt = 0;

  status(): ProviderStatus {
    return { name: this.name, model: this.model, state: this.state, detail: this.detail || undefined };
  }

  init(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.verify();
    return this.initPromise;
  }

  /** Cheap models.get call: validates the key and that the model exists. */
  private async verify(): Promise<void> {
    this.state = 'loading';
    this.detail = config.stt.google.model;

    if (!config.stt.google.apiKey) {
      this.state = 'error';
      this.detail = 'GEMINI_API_KEY is not set (create one at https://aistudio.google.com/apikey)';
      console.error(`[stt] ${this.detail}`);
      throw new Error(this.detail);
    }

    try {
      const res = await fetch(`${config.stt.google.baseUrl}/models/${encodeURIComponent(this.model)}`, {
        headers: { 'x-goog-api-key': config.stt.google.apiKey },
        signal: AbortSignal.timeout(10_000),
      });

      if (res.status === 400 || res.status === 401 || res.status === 403) {
        throw new Error(`Gemini rejected the API key (${res.status}) — check GEMINI_API_KEY`);
      }
      if (res.status === 404) {
        throw new Error(`Model "${this.model}" is not available for this key (404) — set GOOGLE_STT_MODEL`);
      }
      if (!res.ok) {
        throw new Error(`Gemini answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
      }

      this.state = 'ready';
      this.detail = this.model;
      console.log(`[stt] Gemini ready: ${this.model}`);
    } catch (err: any) {
      this.state = 'error';
      this.detail = err?.message ?? String(err);
      console.error('[stt] Gemini unavailable:', this.detail);
      throw err;
    }
  }

  async transcribe(pcm: Int16Array, opts: TranscribeOptions): Promise<string> {
    if (this.state !== 'ready') await this.init().catch(() => undefined);
    if (this.state !== 'ready') throw new Error(`Gemini STT unavailable: ${this.detail}`);
    if (pcm.length < SAMPLE_RATE * 0.3) return '';

    const wav = encodeWav(pcm);

    // Serialise: parallel requests only eat the free-tier quota faster.
    const job = this.chain.then(() => this.request(wav, opts));
    this.chain = job.catch(() => undefined);
    return job;
  }

  private async request(wav: Buffer, opts: TranscribeOptions): Promise<string> {
    const maxAttempts = config.stt.google.maxRetries;
    let useConfig = LANG_CODE[opts.language] !== undefined;
    let lastError = 'Gemini request failed';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const gap = config.stt.google.minIntervalMs - (Date.now() - this.lastRequestAt);
      if (gap > 0) await sleep(gap);
      this.lastRequestAt = Date.now();

      let res: Response;
      try {
        res = await fetch(`${config.stt.google.baseUrl}/models/${encodeURIComponent(this.model)}:generateContent`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': config.stt.google.apiKey,
          },
          body: JSON.stringify(this.buildBody(wav, opts, useConfig)),
          signal: AbortSignal.timeout(config.stt.google.timeoutMs),
        });
      } catch (err: any) {
        lastError = `Gemini request failed: ${err?.message ?? String(err)}`;
        if (attempt < maxAttempts) continue;
        break;
      }

      const raw = await res.text();
      let json: GeminiResponse = {};
      try {
        json = raw ? (JSON.parse(raw) as GeminiResponse) : {};
      } catch {
        lastError = `Gemini returned non-JSON (${res.status})`;
      }

      if (res.ok) {
        const text = (json.candidates ?? [])
          .map((c) => (c.content?.parts ?? []).map((p) => p.text ?? '').join(''))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (text) return text;
        if (json.promptFeedback?.blockReason) {
          lastError = `Gemini refused the audio (${json.promptFeedback.blockReason})`;
        }
        return '';
      }

      // A 400 usually means one of our optional tuning fields is unsupported
      // for this model; retry once with a bare request instead of failing.
      if (res.status === 400 && useConfig) {
        useConfig = false;
        lastError = `Gemini said 400: ${json.error?.message ?? raw.slice(0, 160)}`;
        continue;
      }

      if (res.status === 429 || res.status === 500 || res.status === 503) {
        const hinted = Number((json.error?.details ?? []).find((d) => d.retryDelay)?.retryDelay?.replace('s', ''));
        const backoff = Number.isFinite(hinted) && hinted > 0 ? Math.min(hinted * 1000, 8000) : 2000 * attempt;
        lastError = `Gemini rate limited (${res.status}); retrying in ${Math.round(backoff / 1000)}s`;
        console.warn(`[stt] ${lastError}`);
        if (attempt < maxAttempts) await sleep(backoff);
        continue;
      }

      lastError = `Gemini error ${res.status}: ${json.error?.message ?? raw.slice(0, 160)}`;
      break;
    }

    // Partials are a nice-to-have: dropping one beats tearing down the stream.
    if (opts.kind === 'partial') {
      console.warn(`[stt] dropping partial — ${lastError}`);
      return '';
    }
    throw new Error(lastError);
  }

  private buildBody(wav: Buffer, opts: TranscribeOptions, useConfig: boolean) {
    const parts: Record<string, unknown>[] = [];

    // The transcribe model is already a transcription model; general Flash
    // models need to be told what to do with the audio.
    if (!this.model.includes('transcribe')) {
      parts.push({
        text:
          'Transcribe the speech verbatim. Keep Hindi in Devanagari and English in Latin script, ' +
          'exactly as spoken (code-mixing is expected). Do not translate, summarise or explain. ' +
          'Return only the transcript text.',
      });
    }
    parts.push({ inlineData: { mimeType: 'audio/wav', data: wav.toString('base64') } });

    const body: Record<string, any> = { contents: [{ role: 'user', parts }] };
    const code = LANG_CODE[opts.language];
    // audioTranscriptionConfig only exists on the dedicated transcribe models;
    // general Flash models reject it, so the hint rides on the prompt instead.
    if (useConfig && code && this.model.includes('transcribe')) {
      body.generationConfig = { audioTranscriptionConfig: { languageCodes: [code] } };
    }
    return body;
  }

  async dispose(): Promise<void> {
    this.state = 'idle';
    this.detail = '';
    this.initPromise = null;
  }
}

export const google = new GoogleGeminiProvider();
