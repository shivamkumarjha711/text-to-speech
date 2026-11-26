import { useEffect, useMemo, useRef } from 'react';
import { formatClock, hasDevanagari, wordCount } from '../lib/format';
import type { LiveState } from '../hooks/useTranscription';
import { CopyIcon, SpeakerIcon, SparkIcon } from './Icons';
import { speak } from '../lib/speech';

interface Props {
  state: LiveState;
  onCopy: (text: string) => void;
}

export function LiveTranscript({ state, onCopy }: Props) {
  const scroller = useRef<HTMLDivElement>(null);

  const fullText = useMemo(
    () => state.segments.map((s) => s.text).join(' ').trim(),
    [state.segments],
  );
  const words = wordCount(fullText);
  const hasText = state.segments.length > 0 || Boolean(state.partial);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.segments.length, state.partial?.text]);

  return (
    <section className="panel flex min-h-[320px] flex-col p-5 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <SparkIcon className="h-4 w-4 text-emerald-300" />
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-300">Transcript</h2>
          {state.partial && (
            <span className="chip chip-live">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              live
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-500">
            {words} {words === 1 ? 'word' : 'words'}
          </span>
          <button
            type="button"
            className="icon-btn"
            disabled={!fullText}
            title="Copy transcript"
            onClick={() => onCopy(fullText)}
          >
            <CopyIcon className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={!fullText}
            title="Read aloud (browser TTS)"
            onClick={() => speak(fullText)}
          >
            <SpeakerIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div
        ref={scroller}
        className="mt-4 max-h-[46vh] min-h-[190px] flex-1 overflow-y-auto pr-1 text-[15px] leading-relaxed"
      >
        {!hasText && (
          <div className="flex h-full min-h-[170px] flex-col items-center justify-center gap-3 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-full border border-white/10 bg-white/[0.03] text-slate-500">
              <SparkIcon className="h-5 w-5" />
            </div>
            <p className="max-w-xs text-sm text-slate-400">
              Press the mic and start speaking. Your words appear here within a second or two.
            </p>
            <p className="max-w-xs text-xs text-slate-600">
              Try: “मैं कल office जाऊंगा, meeting ten बजे है।”
            </p>
          </div>
        )}

        {state.segments.map((segment) => (
          <p key={segment.id} className="group mb-2 flex gap-3 text-slate-100 last:mb-0">
            <span className="mt-1 w-10 shrink-0 select-none font-mono text-[10px] text-slate-600">
              {formatClock(segment.startMs)}
            </span>
            <span className={hasDevanagari(segment.text) ? 'devanagari' : undefined}>{segment.text}</span>
          </p>
        ))}

        {state.partial && (
          <p className="mb-2 flex gap-3 text-slate-400">
            <span className="mt-1 w-10 shrink-0 select-none font-mono text-[10px] text-slate-600">
              {formatClock(state.partial.startMs)}
            </span>
            <span className={`italic ${hasDevanagari(state.partial.text) ? 'devanagari' : ''}`}>
              {state.partial.text}
              <span className="ml-0.5 inline-block h-4 w-[2px] translate-y-0.5 animate-pulse bg-emerald-400 align-middle" />
            </span>
          </p>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3 text-[11px] text-slate-500">
        <span>
          {state.segments.length} finalized segment{state.segments.length === 1 ? '' : 's'} · saved to MySQL
        </span>
        <span>{state.saved ? 'Transcript committed to history' : state.phase === 'recording' ? 'Partial results are not stored' : ''}</span>
      </div>
    </section>
  );
}
