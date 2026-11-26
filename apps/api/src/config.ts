import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Repo root: works from both `src/` (tsx) and `dist/` (compiled). */
export const ROOT = path.resolve(here, '../../..');

for (const file of ['.env', '.env.local']) {
  const full = path.join(ROOT, file);
  if (fs.existsSync(full)) dotenv.config({ path: full, override: file === '.env.local' });
}

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// Some shells export PORT=0 ("pick any port"). For this app a random port is
// never what you want, since the web dev proxy targets a fixed one.
const parsedPort = num('PORT', 8787);

export const config = {
  port: parsedPort > 0 ? parsedPort : 8787,
  host: process.env.HOST ?? '127.0.0.1',

  db: {
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: num('DB_PORT', 3306),
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'speech_to_text',
  },

  stt: {
    provider: (process.env.STT_PROVIDER ?? 'local') as 'local' | 'google' | 'speaches',
    model: process.env.WHISPER_MODEL ?? 'Xenova/whisper-base',
    dtype: process.env.WHISPER_DTYPE ?? 'q8',
    speachesUrl: process.env.SPEACHES_URL ?? 'http://127.0.0.1:8000',
    speachesModel: process.env.SPEACHES_MODEL ?? 'Systran/faster-whisper-small',

    google: {
      apiKey: process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY ?? '',
      model: process.env.GOOGLE_STT_MODEL ?? 'gemini-3.5-transcribe',
      baseUrl: (process.env.GOOGLE_STT_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, ''),
      minIntervalMs: num('GOOGLE_MIN_INTERVAL_MS', 3000),
      partialIntervalMs: num('GOOGLE_PARTIAL_INTERVAL_MS', 8000),
      maxRetries: Math.max(1, num('GOOGLE_MAX_ATTEMPTS', 3)),
      timeoutMs: num('GOOGLE_TIMEOUT_MS', 20000),
    },
  },

  streaming: {
    vadThreshold: num('VAD_THRESHOLD', 0.012),
    silenceMs: num('SILENCE_MS', 700),
    partialIntervalMs: num('PARTIAL_INTERVAL_MS', 1200),
    partialWindowMs: num('PARTIAL_WINDOW_MS', 3000),
    maxUtteranceMs: num('MAX_UTTERANCE_MS', 15000),
    minSpeechMs: num('MIN_SPEECH_MS', 300),
    prerollFrames: num('PREROLL_FRAMES', 3),
  },
} as const;

export const WEB_DIST = path.join(ROOT, 'apps/web/dist');
export const MODEL_CACHE = path.join(ROOT, '.cache/transformers');
