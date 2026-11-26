/**
 * Verifies a Gemini API key + model against a local WAV file, exactly the way
 * the API server calls it. Run it before recording in the browser:
 *
 *   node scripts/test-google-stt.mjs                 # uses .devdb/sample.wav
 *   node scripts/test-google-stt.mjs path/to/audio.wav
 *
 * Reads GEMINI_API_KEY / GOOGLE_STT_MODEL from .env (never prints the key).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnv() {
  const env = { ...process.env };
  for (const file of ['.env', '.env.local']) {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) continue;
    for (const line of fs.readFileSync(full, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      const value = m[2].replace(/^["']|["']$/g, '');
      if (file === '.env.local' || env[m[1]] === undefined) env[m[1]] = value;
    }
  }
  return env;
}

const env = loadEnv();
const key = env.GEMINI_API_KEY || env.GOOGLE_API_KEY || '';
const model = env.GOOGLE_STT_MODEL || 'gemini-3.5-transcribe';
const baseUrl = (env.GOOGLE_STT_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');

if (!key) {
  console.error('FAIL: GEMINI_API_KEY is empty. Get a key at https://aistudio.google.com/apikey and put it in .env');
  process.exit(1);
}

const wavPath = path.resolve(root, process.argv[2] || '.devdb/sample.wav');
if (!fs.existsSync(wavPath)) {
  console.error(`FAIL: audio file not found: ${wavPath}`);
  console.error('Generate one first:  powershell -File scripts/say.ps1 -Out .devdb/sample.wav -Text "..."');
  process.exit(1);
}

const wav = fs.readFileSync(wavPath);
console.log(`key: ${key.slice(0, 4)}…${key.slice(-4)} (${key.length} chars)`);
console.log(`model: ${model}`);
console.log(`audio: ${path.relative(root, wavPath)} (${(wav.length / 1024).toFixed(1)} KB)`);

const body = {
  contents: [
    {
      role: 'user',
      parts: [{ inlineData: { mimeType: 'audio/wav', data: wav.toString('base64') } }],
    },
  ],
};
if (!model.includes('transcribe')) {
  body.contents[0].parts.unshift({
    text: 'Transcribe the speech verbatim. Keep Hindi in Devanagari and English in Latin script. Return only the transcript.',
  });
}

const startedAt = Date.now();
const res = await fetch(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(60_000),
});

const raw = await res.text();
let json = {};
try {
  json = raw ? JSON.parse(raw) : {};
} catch {
  /* keep raw for the error message */
}

if (!res.ok) {
  console.error(`\nFAIL: HTTP ${res.status} in ${Date.now() - startedAt} ms`);
  console.error(json?.error?.message ?? raw.slice(0, 400));
  if (res.status === 429) console.error('Free-tier quota hit — wait a minute, or lower GOOGLE_MIN_INTERVAL_MS usage.');
  if (res.status === 400 || res.status === 403) console.error('Key or model rejected — check GEMINI_API_KEY and GOOGLE_STT_MODEL.');
  if (res.status === 404) console.error(`Model "${model}" not available for this key — try gemini-3.8-flash.`);
  process.exit(1);
}

const text = (json.candidates ?? [])
  .map((c) => (c.content?.parts ?? []).map((p) => p.text ?? '').join(''))
  .join(' ')
  .replace(/\s+/g, ' ')
  .trim();

if (!text) {
  console.error('\nFAIL: Gemini answered 200 but returned no text');
  console.error(JSON.stringify(json).slice(0, 600));
  process.exit(1);
}

console.log(`\nPASS in ${Date.now() - startedAt} ms`);
console.log(`transcript: ${text}`);
