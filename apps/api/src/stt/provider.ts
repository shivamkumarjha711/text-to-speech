import { config } from '../config.js';
import { google } from './google.js';
import { localWhisper } from './localWhisper.js';
import { speaches } from './speaches.js';
import type { SttProvider } from './types.js';

export function createProvider(): SttProvider {
  if (config.stt.provider === 'speaches') return speaches;

  if (config.stt.provider === 'google') {
    if (config.stt.google.apiKey) return google;
    console.warn(
      '[stt] STT_PROVIDER=google but GEMINI_API_KEY is empty — falling back to local Whisper. ' +
        'Add the key to .env and restart.',
    );
  }

  return localWhisper;
}

export const provider = createProvider();

export async function initProvider(): Promise<void> {
  try {
    await provider.init();
  } catch {
    // The API stays up and /api/health reports the failure; the UI shows a
    // "model loading / unavailable" state instead of the app crashing.
  }
}
