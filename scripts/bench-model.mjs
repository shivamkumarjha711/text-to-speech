#!/usr/bin/env node
/**
 * Measures cold + warm CPU decode time for a Whisper checkpoint on a real
 * 16 kHz WAV. Used to choose the default model and to document latency.
 *
 * cd apps/api && node ../../scripts/bench-model.mjs Xenova/whisper-base [dtype]
 */
import fs from 'node:fs';
import path from 'node:path';
import { pipeline, env } from '@huggingface/transformers';

const model = process.argv[2] ?? 'Xenova/whisper-base';
const dtype = process.argv[3] ?? 'q8';
const wavPath = process.argv[4] ?? path.resolve('../../.devdb/sample.wav');

function readWav(file) {
  const buf = fs.readFileSync(file);
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'data') {
      const pcm = new Int16Array(buf.buffer.slice(buf.byteOffset + body, buf.byteOffset + body + size));
      const audio = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) audio[i] = pcm[i] / 32768;
      return audio;
    }
    offset = body + size + (size % 2);
  }
  throw new Error('no data chunk');
}

env.cacheDir = path.resolve('../../.cache/transformers');
env.allowLocalModels = false;

const audio = readWav(wavPath);
console.log(`${model} (${dtype}) · ${(audio.length / 16000).toFixed(2)}s audio`);

const loadStart = performance.now();
const asr = await pipeline('automatic-speech-recognition', model, { dtype, device: 'cpu' });
console.log(`load: ${((performance.now() - loadStart) / 1000).toFixed(1)}s`);

async function run(samples, label) {
  const start = performance.now();
  const out = await asr(samples, { task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 });
  const ms = performance.now() - start;
  const audioMs = (samples.length / 16000) * 1000;
  console.log(
    `${label}: ${Math.round(ms)}ms for ${(audioMs / 1000).toFixed(2)}s audio · RTF ${(ms / audioMs).toFixed(2)}`,
  );
  console.log(`   "${String(out.text).trim()}"`);
}

await run(new Float32Array(16000), 'warmup');
await run(audio.subarray(0, 16000 * 4), 'cold 4s');
await run(audio.subarray(0, 16000 * 4), 'warm 4s');
await run(audio, 'warm full');
