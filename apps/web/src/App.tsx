import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HistoryPanel } from './components/HistoryPanel';
import { LiveTranscript } from './components/LiveTranscript';
import { Recorder } from './components/Recorder';
import { SessionModal } from './components/SessionModal';
import { CheckIcon, SparkIcon } from './components/Icons';
import { useTranscription } from './hooks/useTranscription';
import { api } from './lib/api';
import type { Health, Session, Stats } from './lib/types';

export default function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ id: number; message: string } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((message: string) => {
    setToast({ id: Date.now(), message });
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3600);
  }, []);

  const refreshHistory = useCallback(async () => {
    try {
      const [list, summary] = await Promise.all([
        api.listSessions({ q: query.trim() || undefined, includeDeleted }),
        api.stats(),
      ]);
      setSessions(list.items);
      setStats(summary);
    } catch {
      /* handled by the health banner */
    } finally {
      setLoading(false);
    }
  }, [query, includeDeleted]);

  // Debounce typing so each keystroke doesn't hit MySQL.
  useEffect(() => {
    const timer = window.setTimeout(() => void refreshHistory(), query ? 260 : 0);
    return () => window.clearTimeout(timer);
  }, [refreshHistory, query]);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const next = await api.health();
        if (!cancelled) setHealth(next);
      } catch {
        if (!cancelled) setHealth(null);
      }
    };
    void check();
    const timer = window.setInterval(check, health?.stt.state === 'ready' ? 20000 : 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [health?.stt.state]);

  const handleSaved = useCallback(
    (sessionId: string) => {
      void refreshHistory();
      notify('Transcript saved to history');
      setOpenId(null);
      void sessionId;
    },
    [notify, refreshHistory],
  );

  const { state, start, stop, reset } = useTranscription(handleSaved);

  const copy = useCallback(
    async (text: string) => {
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        notify('Copied to clipboard');
      } catch {
        const area = document.createElement('textarea');
        area.value = text;
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
        notify('Copied to clipboard');
      }
    },
    [notify],
  );

  const restore = useCallback(
    async (id: string) => {
      try {
        await api.restoreSession(id);
        notify('Transcript restored');
        await refreshHistory();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Could not restore transcript');
      }
    },
    [notify, refreshHistory],
  );

  const connection = useMemo(() => {
    if (!health) return { label: 'API offline', tone: 'bad' as const };
    if (!health.ok) return { label: 'MySQL offline', tone: 'bad' as const };
    if (health.stt.state === 'ready') return { label: 'Local engine ready', tone: 'ok' as const };
    if (health.stt.state === 'error') return { label: 'Engine error', tone: 'bad' as const };
    return { label: 'Warming up engine', tone: 'warn' as const };
  }, [health]);

  return (
    <div className="min-h-screen bg-[#070b16] text-slate-100">
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -left-40 top-[-10%] h-[420px] w-[420px] rounded-full bg-indigo-600/10 blur-[120px]" />
        <div className="absolute right-[-10%] top-[20%] h-[380px] w-[380px] rounded-full bg-emerald-500/10 blur-[120px]" />
        <div className="absolute inset-0 bg-[linear-gradient(rgba(255,255,255,0.02)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.02)_1px,transparent_1px)] bg-[size:64px_64px] [mask-image:radial-gradient(ellipse_at_top,black,transparent_75%)]" />
      </div>

      <div className="relative mx-auto flex min-h-screen max-w-7xl flex-col px-4 py-6 sm:px-6 lg:px-8">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-400 to-teal-600 text-emerald-950 shadow-lg shadow-emerald-900/30">
              <SparkIcon className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-white">
                Vaani <span className="text-slate-500">·</span>{' '}
                <span className="text-slate-300">Speech to Text</span>
              </h1>
              <p className="text-xs text-slate-500">Real-time Hinglish transcription · local Whisper · MySQL</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`chip ${
                connection.tone === 'ok' ? 'chip-ok' : connection.tone === 'bad' ? 'chip-bad' : 'chip-warn'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  connection.tone === 'ok'
                    ? 'bg-emerald-400'
                    : connection.tone === 'bad'
                      ? 'bg-rose-400'
                      : 'bg-amber-300 animate-pulse'
                }`}
              />
              {connection.label}
            </span>
            <span className="chip hidden sm:inline-flex">100% free · no API key</span>
          </div>
        </header>

        {health && !health.ok && (
          <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
            The API is running but MySQL is unreachable. Check <code className="rounded bg-black/30 px-1">.env</code> and run{' '}
            <code className="rounded bg-black/30 px-1">npm run migrate</code>.
          </div>
        )}
        {!health && (
          <div className="mb-4 rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
            Can’t reach the API on this origin. Start both servers with <code className="rounded bg-black/30 px-1">npm run dev</code>.
          </div>
        )}

        <main className="grid flex-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="grid min-w-0 gap-4">
            <Recorder state={state} provider={health?.stt ?? null} onStart={start} onStop={stop} onReset={reset} />
            <LiveTranscript state={state} onCopy={copy} />

            <div className="grid gap-3 sm:grid-cols-3">
              <Metric label="Sessions" value={stats ? String(stats.sessions) : '—'} hint="saved transcripts" />
              <Metric label="Words" value={stats ? String(stats.words) : '—'} hint="across history" />
              <Metric
                label="Speech"
                value={stats ? `${Math.round(stats.speechMs / 1000)}s` : '—'}
                hint={`${stats?.completed ?? 0} completed`}
              />
            </div>
          </div>

          <div className="min-h-0 lg:sticky lg:top-6">
            <HistoryPanel
              sessions={sessions}
              stats={stats}
              loading={loading}
              query={query}
              includeDeleted={includeDeleted}
              onQuery={setQuery}
              onToggleDeleted={setIncludeDeleted}
              onOpen={setOpenId}
              onRestore={restore}
              onRefresh={() => void refreshHistory()}
            />
          </div>
        </main>

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-4 text-[11px] text-slate-600">
          <span>Whisper (transformers.js, ONNX) · Fastify · MySQL 8 · React</span>
          <span className="flex items-center gap-1.5">
            <CheckIcon className="h-3.5 w-3.5 text-emerald-500" />
            Audio never leaves your machine
          </span>
        </footer>
      </div>

      {openId && (
        <SessionModal
          sessionId={openId}
          onClose={() => setOpenId(null)}
          onChanged={(message) => {
            notify(message);
            void refreshHistory();
          }}
          onCopy={copy}
        />
      )}

      {toast && (
        <div
          key={toast.id}
          className="toast fixed bottom-5 left-1/2 z-[60] flex -translate-x-1/2 items-center gap-2 rounded-xl border border-white/10 bg-slate-900/95 px-4 py-2.5 text-sm text-slate-100 shadow-2xl"
        >
          <CheckIcon className="h-4 w-4 text-emerald-400" />
          {toast.message}
        </div>
      )}
    </div>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="panel px-4 py-3">
      <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500">{label}</p>
      <p className="mt-1 font-mono text-2xl font-semibold text-white">{value}</p>
      <p className="text-[10px] text-slate-600">{hint}</p>
    </div>
  );
}
