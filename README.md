# Vaani — Real-time Hinglish Speech to Text

A "Speech to Text" web app where you speak Hindi, English, or a mix of both, and the
transcript appears while you speak. Every finalized utterance is stored in MySQL and
managed from the dashboard: rename, edit, delete, restore, search, and roll back to any
earlier revision.

Everything runs locally with free and open-source software. **No API keys, no paid
service, no audio leaves the machine.**

---

## Features

- **Live capture** — `getUserMedia` + `AudioWorklet`, resampled to 16 kHz mono PCM in
  100 ms frames. No `MediaRecorder`, because compressed containers cannot be fed to
  Whisper.
- **Google Gemini transcription (default)** — the Gemini API free tier
  (`gemini-3.5-flash-lite` by default; `gemini-3.5-transcribe` for better Hinglish when it is
  not returning 503). No billing account, no SDK, no server-side model download. Handles
  code-mixed Hindi + English without a language hint.
- **Local Whisper fallback** — `Xenova/whisper-base` (q8 ONNX) through
  `@huggingface/transformers`, running in-process on CPU. Works offline, no key. Used
  automatically if `STT_PROVIDER=google` but no key is configured.
- **Utterance segmentation** — energy VAD with pre-roll, a silence threshold, and a
  max-length cutoff, so each final segment is a natural phrase.
- **Partial (volatile) results** — the trailing window is re-decoded while you speak and
  shown in italics until the utterance is finalized. Finals alone are persisted.
- **Dashboard CRUD** — sessions and individual segments can be edited or deleted; the
  whole transcript can be replaced. Every edit creates a restorable revision.
- **Safety nets** — soft delete with "Show deleted" + restore, hard delete on demand,
  full-text search (title + transcript).
- **Free TTS** — browser `SpeechSynthesis` reads any transcript back, preferring a Hindi
  voice for Devanagari text.
- **Honest audio policy** — audio is processed in memory and never written to disk.

---

## Stack (all $0)

| Layer | Choice | Licence |
|---|---|---|
| Runtime | Node 20+ / TypeScript (ESM) | MIT |
| HTTP + WS | Fastify 5, `@fastify/websocket` | MIT |
| Speech-to-text (default) | Gemini `gemini-3.5-transcribe` (Google AI Studio free tier) | Google API terms |
| Speech-to-text (offline) | Whisper via `@huggingface/transformers` (ONNX Runtime, CPU) | MIT (code + weights) |
| Optional sidecar | Speaches / faster-whisper, OpenAI-compatible | MIT / Apache-2.0 |
| Database | MySQL 8 (utf8mb4) | GPL (server) |
| DB driver | `mysql2` (no ORM, hand-written SQL) | MIT |
| Validation | Zod | MIT |
| Frontend | React 19, Vite 6, Tailwind CSS 4 | MIT |
| Text-to-speech | Browser SpeechSynthesis | built in |

There is no authentication layer: this is a single-user local app, and adding accounts
would be scope the assignment does not ask for.

---

## Architecture

```
Browser (React)                       Node / Fastify                    MySQL 8
┌─────────────────────┐  100 ms PCM  ┌────────────────────────┐      ┌───────────────┐
│ getUserMedia        │─────────────▶│ GET /ws/stream         │      │ sessions      │
│ AudioWorklet        │  Int16LE     │ ├ session ownership    │      │ segments      │
│ 48k → 16k, mono     │  binary      │ ├ LiveTranscriber      │─────▶│ revisions     │
│ RMS level meter     │              │ │  ├ energy VAD        │      └───────────────┘
│ partial / final UI  │◀─────────────│ │  ├ partial decodes   │
└─────────────────────┘  JSON events │ │  └ final → SQL       │
         REST /api/* ────────────────▶│ CRUD + search          │
                                      │ WhisperProvider (ONNX) │
                                      └────────────────────────┘
```

**Why a server-proxied WebSocket?** Audio and transcripts pass through one place, so the
model choice, segmentation, persistence, and cost stay on the server. A browser-direct
connection to a hosted STT API would create a second write path and expose a key.

**Provider seam.** `SttProvider` (`init`, `status`, `transcribe`, `dispose`) has three
implementations: `google-gemini` (HTTP, default), in-process `local-whisper`, and the
`speaches` HTTP sidecar. Switching is one env var, not a rewrite.

With Gemini the local VAD still does the segmentation, so each finalized utterance is one
API call carrying a small 16 kHz WAV. Audio is not uploaded anywhere else and is never
written to disk.

### Streaming behaviour

1. The worklet emits 100 ms frames; the client also computes RMS for the meter.
2. The server buffer collects frames. When RMS crosses `VAD_THRESHOLD`, an utterance
   starts and includes 3 pre-roll frames so the first syllable is not clipped.
3. Every `PARTIAL_INTERVAL_MS` the last `PARTIAL_WINDOW_MS` is decoded and sent as a
   volatile partial, unless two decodes are already queued (backpressure drops it).
4. `SILENCE_MS` of quiet (or `MAX_UTTERANCE_MS` of speech) finalizes the utterance. The
   final text is written to `segments`, and `sessions.full_text` is recomputed in the same
   transaction.
5. `stop` flushes the open utterance, waits for queued decodes, writes session stats, and
   only then sends `done` and closes the socket.

---

## Quick start

### 1. Prerequisites

- Node.js **20.11+** (developed on 20.11)
- MySQL **8.0+** running locally, or Docker

### 2. Install and configure

```bash
npm install
cp .env.example .env
```

Edit `.env` with your MySQL credentials. Create the database once:

```sql
CREATE DATABASE speech_to_text CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
```

If you prefer Docker for MySQL only:

```bash
docker compose up -d mysql
# then in .env: DB_PORT=3306, DB_PASSWORD=change-me
```

### 3. Migrate and run

```bash
npm run migrate     # creates sessions / segments / revisions
npm run dev         # API on :8787, UI on http://localhost:5173
```

Open **http://localhost:5173**, allow the microphone, press the button and speak.
Microphone access requires `localhost` or HTTPS.

With `STT_PROVIDER=google`, put `GEMINI_API_KEY` in `.env` first (see below). No model
download happens; `GET /api/health` shows `google-gemini` as `ready` within a second.

With `STT_PROVIDER=local`, the first recording triggers a one-time model download
(~75 MB for `whisper-base` q8) into `.cache/transformers`. `GET /api/health` reports
`loading` until it is ready; the API and UI stay responsive meanwhile.

### Getting a free Google API key

1. Open <https://aistudio.google.com/apikey> and sign in with a Google account.
2. Accept the terms if asked. AI Studio creates a project + key automatically; otherwise
   click **Create API key** and pick that project.
3. Copy the key (it starts with `AIza…`) and put it in `.env`:

   ```
   STT_PROVIDER=google
   GEMINI_API_KEY=AIza...your-key
   GOOGLE_STT_MODEL=gemini-3.5-flash-lite
   ```

   Model choice: `gemini-3.5-transcribe` is purpose-built for transcription and handles
   code-mixed Hindi/English best, but Google frequently answers `503 high demand` for it;
   `gemini-3.5-flash-lite` (the default here) is fast and was verified end to end on the free
   tier. Switch models with `GOOGLE_STT_MODEL` — no code change.

4. Do **not** add a billing account — free tier stops being free the moment a project is
   billed. Free-tier prompts/audio may be used by Google to improve its products.
5. Verify the key before recording (prints the transcript, never the key):

   ```bash
   node scripts/test-google-stt.mjs            # uses .devdb/sample.wav
   node scripts/test-google-stt.mjs my.wav
   ```

6. Restart the API and check `curl http://127.0.0.1:8787/api/health` reports
   `"state":"ready"`.

**Free-tier rate limits are low** (a few requests per minute). The provider serialises
requests, spaces them by `GOOGLE_MIN_INTERVAL_MS`, backs off on `429` and simply drops
partial hypotheses instead of breaking the session. If you hit the quota mid-demo, wait a
minute or switch to `STT_PROVIDER=local`.

### Production mode

```bash
npm run build       # web bundle + compiled API
npm start           # API serves the UI and /api on http://127.0.0.1:8787
```

---

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | API port (falls back to 8787 if the environment exports `0`) |
| `HOST` | `127.0.0.1` | Bind address |
| `DB_HOST` / `DB_PORT` | `127.0.0.1` / `3306` | MySQL location |
| `DB_USER` / `DB_PASSWORD` / `DB_NAME` | `root` / — / `speech_to_text` | Credentials |
| `STT_PROVIDER` | `local` | `google`, `local` or `speaches` |
| `GEMINI_API_KEY` | — | Google AI Studio key; required for `STT_PROVIDER=google` |
| `GOOGLE_STT_MODEL` | `gemini-3.5-flash-lite` | `gemini-3.5-transcribe`, `gemini-3.8-flash` also work |
| `GOOGLE_MIN_INTERVAL_MS` | `3000` | Minimum gap between Gemini requests |
| `GOOGLE_PARTIAL_INTERVAL_MS` | `8000` | Partial-decode cadence to protect the free quota |
| `GOOGLE_MAX_ATTEMPTS` | `3` | Retries per request on 429/5xx |
| `GOOGLE_TIMEOUT_MS` | `20000` | Per-request timeout |
| `WHISPER_MODEL` | `Xenova/whisper-base` | Any transformers.js Whisper checkpoint |
| `WHISPER_DTYPE` | `q8` | `q8` (fast), `fp32`, `fp16` |
| `SPEACHES_URL` / `SPEACHES_MODEL` | `http://127.0.0.1:8000` / `Systran/faster-whisper-small` | Used by the sidecar provider |
| `VAD_THRESHOLD` | `0.012` | RMS gate for speech |
| `SILENCE_MS` | `700` | Quiet time that closes an utterance |
| `PARTIAL_INTERVAL_MS` | `1200` | How often to attempt a partial decode |
| `PARTIAL_WINDOW_MS` | `3000` | Trailing audio re-decoded for partials |
| `MAX_UTTERANCE_MS` | `15000` | Hard split for long monologues |
| `MIN_SPEECH_MS` | `300` | Ignore coughs/clicks shorter than this |
| `PREROLL_FRAMES` | `3` | Frames kept before speech onset |

### Choosing a model

| Model | Measured RTF* | Trade-off |
|---|---|---|
| `Xenova/whisper-base` (default) | **0.44 – 0.77** | Fast enough to feel live; weaker on code-switched Hinglish |
| `Xenova/whisper-small` | 1.05 – 2.94 | Noticeably better Hindi/Hinglish, ~4× slower on this CPU |
| `Xenova/whisper-medium` | — | GPU territory; not practical on CPU |

\* RTF = decode time ÷ audio duration, measured on the development laptop
(8.9 s WAV: base 3.9 s, small 9.3 s; 4 s window: base 3.1 s, small 11.7 s). With `base`, a
finalized phrase lands roughly 2 s after you pause.

Set `WHISPER_MODEL=Xenova/whisper-small` in `.env` and restart for better Hindi accuracy at
the cost of latency.

**Partials are best-effort on CPU.** Whisper pads every decode to a 30 s window, so even a
short partial costs a fixed ~2–3 s. On short phrases the final often wins the race; the
partial UI mainly helps with longer sentences.

---

## REST API

All responses are JSON. Errors use `{ "error": "..." }`; validation failures include
`issues[]`.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | DB status, provider state/model, uptime |
| `GET` | `/api/stats` | Session/word/speech totals |
| `GET` | `/api/sessions?q=&limit=&cursor=&includeDeleted=` | Search + keyset pagination |
| `POST` | `/api/sessions` | Create `{ language?: "auto"\|"hi"\|"en" }` |
| `GET` | `/api/sessions/:id` | Session + segments + revisions |
| `PATCH` | `/api/sessions/:id` | Rename, change language, replace `fullText` |
| `DELETE` | `/api/sessions/:id[?hard=true]` | Soft delete (default) or permanent |
| `POST` | `/api/sessions/:id/restore` | Undo a soft delete |
| `PATCH` | `/api/sessions/:id/segments/:segmentId` | Edit one segment |
| `DELETE` | `/api/sessions/:id/segments/:segmentId` | Delete one segment |
| `POST` | `/api/sessions/:id/revisions/:version/restore` | Roll the transcript back |
| `GET` | `/ws/stream?sessionId=&language=` | Binary PCM in; `ready`/`partial`/`final`/`done` out |

### WebSocket messages

Client → server: raw little-endian Int16 mono PCM frames, plus
`{"type":"stop"}` or `{"type":"config","language":"hi"}`.

Server → client:

```jsonc
{ "type": "ready", "sessionId": "…", "provider": { "name": "local-whisper", "state": "ready" } }
{ "type": "partial", "text": "…", "startMs": 1200, "endMs": 4200 }
{ "type": "final", "segment": { "id": 12, "seq": 0, "text": "…", "startMs": 0, "endMs": 4400 },
  "decodeMs": 1930, "rtf": 0.44 }
{ "type": "done", "status": "completed", "stats": { "elapsedMs": 9900, "speechMs": 6900, "segments": 2 } }
```

---

## Data model

```
sessions 1 ─── n segments
   1      ─── n revisions
```

- `sessions` — ULID id, title, language, provider/model, status, duration, speech time,
  denormalized `full_text`, `deleted_at` for soft delete.
- `segments` — finalized utterances with `seq`, timings, source. Unique `(session_id, seq)`.
- `revisions` — append-only text snapshots created on every edit, with `edit_kind`
  (`replace`, `segment-edit`, `segment-delete`, `restore`) and a version number.

`full_text` is always recomputed from segments inside the same transaction, so search and
the history list never disagree with the segment rows. Replacing the whole transcript
collapses it into one `manual` segment; restoring a revision does the same.

Foreign keys cascade, so hard-deleting a session removes its segments and revisions.
`utf8mb4_0900_ai_ci` keeps Devanagari and mixed-script text intact.

---

## Verification

Both scripts run against a live API with the model ready.

```bash
# Full CRUD surface: rename, transcript replace, segment edit/delete,
# revisions, soft delete, restore, hard delete, validation.
node scripts/smoke-crud.mjs

# Real audio through the real WebSocket, then checks MySQL:
# generates speech locally (Windows), streams 16 kHz PCM, asserts finals persisted + searchable.
powershell -ExecutionPolicy Bypass -File scripts/say.ps1 \
  -OutPath "$(cygpath -w "$PWD/.devdb/sample.wav")" \
  -Text "Hello, this is a test of the real time speech to text system."
node --experimental-websocket scripts/smoke-stream.mjs .devdb/sample.wav auto

# Model latency benchmark on the same WAV.
cd apps/api && node ../../scripts/bench-model.mjs Xenova/whisper-base q8
```

Measured results on the dev machine: 2 finals, both persisted, `speech_ms` 6900,
search finds the session, RTF 0.44–0.46. The CRUD script passes all 19 checks. The
production bundle was served by the compiled API and verified for HTML, JS, CSS, the
worklet, SPA fallback, `/api` and `/ws`.

---

## Project layout

```
apps/api/
  migrations/001_init.sql     schema
  src/config.ts               env parsing
  src/db/                     pool, migrations, repository SQL
  src/routes/api.ts           REST CRUD
  src/routes/stream.ts        PCM websocket
  src/stt/                    audio utils, VAD segmenter, providers
apps/web/
  public/pcm-worklet.js       downsample → 16 kHz Int16 frames
  src/hooks/useTranscription  capture + socket lifecycle
  src/components/             recorder, transcript, history, detail modal
scripts/                      smoke tests, benchmark, local speech generator
```

---

## Limitations and notes

- **Gemini free-tier quota is small** (a few requests per minute, per project). Latency per
  finalized phrase is roughly one network round trip; partials are throttled to 8 s to stay
  under the limit. `node scripts/test-google-stt.mjs` is the fastest way to tell whether a
  failure is your key, the model name, or the quota.
- **Code-switching accuracy is model-bound.** Whisper handles Hindi and English but
  switches mid-sentence less gracefully than dedicated Hinglish models; `whisper-small`
  is the practical upgrade. There is no transliteration layer, so output script follows
  what the model emits.
- **CPU inference is the latency budget.** The default model keeps the demo responsive;
  larger models trade latency for accuracy. GPU acceleration is not wired in.
- **No audio retention** means you cannot re-transcribe an old recording — only text and
  timings are stored. That is deliberate.
- **Single user, no auth.** Deploying this on a public host would need authentication,
  rate limits, and HTTPS before it is safe.
- **Microphone on another device** needs HTTPS; `localhost` is the only insecure-context
  exception browsers grant.
- **Licences:** application code is MIT; Whisper weights are MIT; MySQL server is GPLv2;
  Docker Desktop has its own free-use terms for personal/educational work.
- The optional `speaches` provider is implemented but was not exercised in this
  environment (no Docker daemon); the local provider is fully tested.

---

Built for the "Real-time Transcription" assignment: Node + relational database, real-time
multilingual transcription, persistent history, and full CRUD.
