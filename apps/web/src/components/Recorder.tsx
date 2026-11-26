import React, { useState } from 'react';
import { formatClock } from '../lib/format';
import type { Language } from '../lib/types';
import type { LiveState } from '../hooks/useTranscription';
import { MicIcon, StopIcon, ClockIcon } from './Icons';

interface ProviderInfo {
  name: string;
  model: string;
  state: string;
  detail?: string;
}

interface Props {
  state: LiveState;
  provider: ProviderInfo | null;
  onStart: (language: Language) => void;
  onStop: () => void;
  onReset: () => void;
}

const LANGUAGES: Array<{ value: Language; label: string; hint: string }> = [
  { value: 'auto', label: 'Auto', hint: 'Detects Hindi + English' },
  { value: 'hi', label: 'हिन्दी', hint: 'Force Hindi' },
  { value: 'en', label: 'English', hint: 'Force English' },
];

const STATE_LABEL: Record<string, string> = {
  idle: 'Starting model',
  loading: 'Loading model',
  ready: 'Model ready',
  error: 'Model failed',
};

export function Recorder({ state, provider, onStart, onStop, onReset }: Props) {
  const recording = state.phase === 'recording';
  const busy = state.phase === 'starting' || state.phase === 'stopping';
  const [language, setLanguage] = useState<Language>('auto');
  const modelState = provider?.state ?? 'idle';
  const modelBlocked = modelState === 'error';

  const bars = Array.from({ length: 20 });

  return (
    <section className="panel relative overflow-hidden p-5 sm:p-6">
      <div
        className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full blur-3xl transition-opacity duration-700"
        style={{
          background: recording
            ? 'radial-gradient(circle, rgba(16,185,129,0.30), transparent 70%)'
            : 'radial-gradient(circle, rgba(99,102,241,0.18), transparent 70%)',
        }}
      />

      <div className="relative flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-white">Live transcription</h2>
          <p className="mt-0.5 text-sm text-slate-400">
            Speak naturally — mix Hindi and English in the same sentence.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`chip ${
              modelState === 'ready'
                ? 'chip-ok'
                : modelState === 'error'
                  ? 'chip-bad'
                  : 'chip-warn'
            }`}
            title={provider?.detail ? `${provider.model} · ${provider.detail}` : provider?.model}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                modelState === 'ready'
                  ? 'bg-emerald-400'
                  : modelState === 'error'
                    ? 'bg-rose-400'
                    : 'bg-amber-300 animate-pulse'
              }`}
            />
            {STATE_LABEL[modelState] ?? modelState}
          </span>
          <span className="chip hidden sm:inline-flex">{provider?.name ?? 'local-whisper'}</span>
        </div>
      </div>

      <div className="relative mt-6 flex flex-col items-center gap-6 sm:flex-row sm:items-center">
        <div className="relative flex h-32 w-32 shrink-0 items-center justify-center">
          {recording && (
            <>
              <span className="pulse-ring" />
              <span className="pulse-ring [animation-delay:1s]" />
            </>
          )}
          <button
            type="button"
            disabled={busy || modelBlocked}
            onClick={recording ? onStop : () => onStart(language)}
            aria-label={recording ? 'Stop recording' : 'Start recording'}
            className={`relative z-10 flex h-24 w-24 items-center justify-center rounded-full text-white shadow-2xl transition
              ${
                recording
                  ? 'bg-gradient-to-br from-rose-500 to-red-600 shadow-rose-900/40 hover:from-rose-400'
                  : 'bg-gradient-to-br from-emerald-400 to-teal-600 shadow-emerald-900/40 hover:from-emerald-300'
              }
              disabled:cursor-not-allowed disabled:from-slate-600 disabled:to-slate-700 disabled:shadow-none`}
          >
            {busy ? (
              <span className="h-7 w-7 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            ) : recording ? (
              <StopIcon className="h-9 w-9" />
            ) : (
              <MicIcon className="h-10 w-10" />
            )}
          </button>
        </div>

        <div className="w-full flex-1">
          <div className="flex items-baseline gap-3">
            <span className={`font-mono text-4xl font-semibold tabular-nums ${recording ? 'text-white' : 'text-slate-300'}`}>
              {formatClock(state.elapsedMs)}
            </span>
            <span className="flex items-center gap-1 text-xs text-slate-500">
              <ClockIcon className="h-3.5 w-3.5" />
              {recording ? 'listening' : state.saved ? 'saved' : 'ready'}
            </span>
          </div>

          <div className="mt-3 flex h-12 items-center gap-[3px]" aria-hidden>
            {bars.map((_, i) => {
              const shape = 0.35 + Math.abs(Math.sin((i / bars.length) * Math.PI * 2.4)) * 0.65;
              const h = recording ? Math.max(6, state.level * 46 * shape + 4) : 4;
              return (
                <span
                  key={i}
                  className={`w-1 rounded-full transition-all duration-150 ${
                    recording ? 'bg-gradient-to-t from-emerald-500/50 to-emerald-300' : 'bg-white/10'
                  }`}
                  style={{ height: `${h}px` }}
                />
              );
            })}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {LANGUAGES.map((l) => {
              const active = language === l.value;
              return (
                <button
                  key={l.value}
                  type="button"
                  title={l.hint}
                  disabled={recording || busy}
                  onClick={() => setLanguage(l.value)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition disabled:cursor-not-allowed ${
                    active
                      ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-200'
                      : 'border-white/10 bg-white/[0.03] text-slate-400 hover:border-white/20 hover:text-slate-200'
                  }`}
                >
                  {l.label}
                </button>
              );
            })}
            {state.metrics && (
              <span className="ml-auto font-mono text-[11px] text-slate-500">
                decode {state.metrics.decodeMs}ms · RTF {state.metrics.rtf.toFixed(2)}
              </span>
            )}
          </div>
        </div>
      </div>

      {state.error && (
        <div className="relative mt-5 flex items-start justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-200">
          <span>{state.error}</span>
          <button type="button" onClick={onReset} className="shrink-0 text-xs font-semibold underline underline-offset-2">
            Dismiss
          </button>
        </div>
      )}

      {!recording && modelState === 'loading' && (
        <p className="relative mt-4 text-xs text-slate-500">
          The local Whisper model is warming up. You can start now — the first phrase may take a little longer.
        </p>
      )}
    </section>
  );
}
