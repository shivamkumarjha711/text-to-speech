import { hasDevanagari } from '../lib/format';

/**
 * Zero-cost text to speech: the browser's built-in speechSynthesis.
 * Uses a Hindi voice when the text is Devanagari, otherwise Indian English,
 * and falls back to whatever voice the platform offers.
 */
export function speak(text: string): boolean {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text.trim()) return false;

  const synth = window.speechSynthesis;
  synth.cancel();

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = hasDevanagari(text) ? 'hi-IN' : 'en-IN';
  utterance.rate = 0.95;
  utterance.pitch = 1;

  const voices = synth.getVoices();
  const preferred =
    voices.find((v) => v.lang.replace('_', '-').toLowerCase() === utterance.lang.toLowerCase()) ??
    voices.find((v) => v.lang.toLowerCase().startsWith(utterance.lang.slice(0, 2)));
  if (preferred) utterance.voice = preferred;

  synth.speak(utterance);
  return true;
}

export function speechAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}
