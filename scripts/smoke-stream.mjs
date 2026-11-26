#!/usr/bin/env node
/**
 * End-to-end stream test with no browser and no paid service:
 *  1. generate speech (see scripts/say.ps1) -> 16 kHz mono WAV
 *  2. create a session over REST
 *  3. stream the PCM over /ws/stream exactly like the AudioWorklet does
 *  4. assert finals arrived and were persisted in MySQL
 *
 * Usage: node --experimental-websocket scripts/smoke-stream.mjs <file.wav> [auto|hi|en]
 */
import fs from 'node:fs';

const [, , wavPath, language = 'auto'] = process.argv;
if (!wavPath) {
  console.error('usage: smoke-stream.mjs <16k-mono.wav> [auto|hi|en]');
  process.exit(2);
}

const API = process.env.API_ORIGIN ?? 'http://127.0.0.1:8787';

function parseWav(buffer) {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file');
  }
  let offset = 12;
  let fmt = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      fmt = {
        format: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        sampleRate: buffer.readUInt32LE(body + 4),
        bits: buffer.readUInt16LE(body + 14),
      };
    }
    if (id === 'data') {
      if (!fmt) throw new Error('data chunk before fmt');
      return { ...fmt, pcm: buffer.subarray(body, Math.min(body + size, buffer.length)) };
    }
    offset = body + size + (size % 2);
  }
  throw new Error('no data chunk');
}

const wav = parseWav(fs.readFileSync(wavPath));
if (wav.format !== 1 || wav.channels !== 1 || wav.sampleRate !== 16000 || wav.bits !== 16) {
  throw new Error(
    `expected PCM 16 kHz mono 16-bit, got format=${wav.format} ch=${wav.channels} sr=${wav.sampleRate} bits=${wav.bits}`,
  );
}

const audioMs = (wav.pcm.length / 2 / 16000) * 1000;
console.log(`audio: ${audioMs.toFixed(0)} ms · ${wav.pcm.length} bytes`);

const created = await fetch(`${API}/api/sessions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ language }),
});
if (!created.ok) throw new Error(`create session failed: ${created.status} ${await created.text()}`);
const session = await created.json();
console.log(`session: ${session.id}`);

const url = `${API.replace('http', 'ws')}/ws/stream?sessionId=${encodeURIComponent(session.id)}&language=${language}`;
const socket = new WebSocket(url);
socket.binaryType = 'arraybuffer';

const finals = [];
let partials = 0;
let provider = null;
let closed = false;
let resolveDone;
const done = new Promise((resolve) => (resolveDone = resolve));

socket.onmessage = (event) => {
  const msg = JSON.parse(String(event.data));
  if (msg.type === 'ready') {
    provider = msg.provider;
    console.log(`ready: ${msg.provider.name} (${msg.provider.state})`);
  } else if (msg.type === 'partial') {
    partials++;
    process.stdout.write(`\r  partial: ${msg.text.slice(0, 90).padEnd(90)}`);
  } else if (msg.type === 'final') {
    finals.push(msg);
    process.stdout.write('\n');
    console.log(`  final  [${(msg.segment.startMs / 1000).toFixed(1)}s] ${msg.segment.text} (${msg.decodeMs}ms, RTF ${msg.rtf})`);
  } else if (msg.type === 'error') {
    console.error(`  error: ${msg.message}`);
  } else if (msg.type === 'done') {
    closed = true;
    resolveDone(msg);
  }
};
socket.onerror = () => {
  console.error('socket error');
  process.exit(1);
};
socket.onclose = (event) => {
  if (!closed) {
    console.error(`socket closed early: ${event.code} ${event.reason}`);
    resolveDone({ status: 'closed' });
  }
};

await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  setTimeout(() => reject(new Error('websocket did not open')), 10000);
});

const frameBytes = 3200; // 100 ms of 16 kHz mono Int16
for (let offset = 0; offset < wav.pcm.length; offset += frameBytes) {
  if (socket.readyState !== WebSocket.OPEN) break;
  const frame = wav.pcm.subarray(offset, Math.min(offset + frameBytes, wav.pcm.length));
  socket.send(frame);
  await new Promise((r) => setTimeout(r, 40));
}
// Real recordings end with a trailing pause; without it the last utterance
// would still be open when stop arrives (which is handled, but less realistic).
for (let i = 0; i < 10; i++) {
  socket.send(Buffer.alloc(frameBytes));
  await new Promise((r) => setTimeout(r, 30));
}
socket.send(JSON.stringify({ type: 'stop' }));

const result = await Promise.race([done, new Promise((r) => setTimeout(() => r({ status: 'timeout' }), 40000))]);
console.log(`\ndone: ${result.status}`);

const detailRes = await fetch(`${API}/api/sessions/${session.id}`);
const detail = await detailRes.json();
const storedText = detail.session.text;

console.log(`provider: ${provider?.name}`);
console.log(`finals received: ${finals.length}, partials: ${partials}`);
console.log(`segments in DB: ${detail.segments.length}`);
console.log(`stored text: ${JSON.stringify(storedText)}`);
console.log(`duration ms: ${detail.session.durationMs}, speech ms: ${detail.session.speechMs}`);
console.log(`session status: ${detail.session.status}`);

// Search for words that are actually in this transcript, so the check works
// with any provider (local Whisper or Gemini produce different text).
const keyword = String(detail.session.text ?? '').trim().split(/\s+/).filter((w) => w.length >= 3)[0] ?? 'speech';
const searchRes = await fetch(`${API}/api/sessions?q=${encodeURIComponent(keyword)}&limit=5`);
const search = await searchRes.json();
const found = search.items.some((item) => item.id === session.id);

const ok =
  finals.length > 0 &&
  detail.segments.length === finals.length &&
  storedText.trim().length > 0 &&
  detail.session.status === 'completed' &&
  found;

console.log(`search finds session: ${found}`);
console.log(ok ? '\nPASS: realtime stream persisted and searchable' : '\nFAIL: pipeline assertions failed');
process.exit(ok ? 0 : 1);
