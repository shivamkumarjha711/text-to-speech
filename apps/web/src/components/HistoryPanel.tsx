import { clip, formatDuration, relativeTime, wordCount } from '../lib/format';
import type { Session, Stats } from '../lib/types';
import { ClockIcon, RestoreIcon, SearchIcon, TrashIcon } from './Icons';

interface Props {
  sessions: Session[];
  stats: Stats | null;
  loading: boolean;
  query: string;
  includeDeleted: boolean;
  onQuery: (value: string) => void;
  onToggleDeleted: (value: boolean) => void;
  onOpen: (id: string) => void;
  onRestore: (id: string) => void;
  onRefresh: () => void;
}

const STATUS_STYLES: Record<string, string> = {
  completed: 'bg-emerald-400/10 text-emerald-300 border-emerald-400/20',
  recording: 'bg-amber-400/10 text-amber-200 border-amber-400/20',
  aborted: 'bg-slate-400/10 text-slate-400 border-white/10',
};

export function HistoryPanel({
  sessions,
  stats,
  loading,
  query,
  includeDeleted,
  onQuery,
  onToggleDeleted,
  onOpen,
  onRestore,
  onRefresh,
}: Props) {
  return (
    <aside className="panel flex min-h-0 flex-col p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-300">History</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {stats ? `${stats.sessions} sessions · ${stats.words} words` : 'Loading…'}
          </p>
        </div>
        <button type="button" className="text-xs font-medium text-slate-400 hover:text-white" onClick={onRefresh}>
          Refresh
        </button>
      </div>

      <div className="relative mt-3">
        <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
        <input
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder="Search transcripts…"
          className="w-full rounded-xl border border-white/10 bg-black/20 py-2 pl-9 pr-3 text-sm text-slate-200 outline-none transition placeholder:text-slate-600 focus:border-emerald-400/40 focus:ring-2 focus:ring-emerald-400/10"
        />
      </div>

      <label className="mt-2.5 flex cursor-pointer select-none items-center gap-2 text-[11px] text-slate-500">
        <input
          type="checkbox"
          checked={includeDeleted}
          onChange={(event) => onToggleDeleted(event.target.checked)}
          className="h-3.5 w-3.5 rounded border-white/20 bg-black/30 accent-emerald-500"
        />
        Show deleted
      </label>

      <div className="-mx-1 mt-3 min-h-0 flex-1 space-y-1.5 overflow-y-auto px-1 pb-1">
        {loading && sessions.length === 0 && (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-[74px] animate-pulse rounded-xl border border-white/5 bg-white/[0.03]" />
            ))}
          </div>
        )}

        {!loading && sessions.length === 0 && (
          <div className="rounded-xl border border-dashed border-white/10 px-4 py-8 text-center text-xs text-slate-500">
            {query ? 'No transcripts match that search.' : 'Your recordings will show up here.'}
          </div>
        )}

        {sessions.map((session) => {
          const deleted = Boolean(session.deletedAt);
          const words = wordCount(session.text);
          return (
            <div
              key={session.id}
              className={`group relative rounded-xl border transition ${
                deleted
                  ? 'border-white/5 bg-white/[0.015] opacity-60'
                  : 'border-white/[0.07] bg-white/[0.025] hover:border-emerald-400/25 hover:bg-emerald-400/[0.04]'
              }`}
            >
              <button
                type="button"
                onClick={() => onOpen(session.id)}
                className="w-full px-3 py-2.5 text-left"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="line-clamp-1 pr-2 text-[13px] font-medium text-slate-100">
                    {session.title || 'Untitled recording'}
                  </span>
                  <span
                    className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${
                      STATUS_STYLES[session.status] ?? STATUS_STYLES.aborted
                    }`}
                  >
                    {session.status}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-500">
                  {clip(session.text, 96) || 'No speech detected'}
                </p>
                <div className="mt-1.5 flex items-center gap-2 font-mono text-[10px] text-slate-600">
                  <span>{relativeTime(session.createdAt)}</span>
                  <span>·</span>
                  <span className="flex items-center gap-1">
                    <ClockIcon className="h-3 w-3" />
                    {formatDuration(session.durationMs)}
                  </span>
                  <span>·</span>
                  <span>{words}w</span>
                  <span className="ml-auto uppercase">{session.language}</span>
                </div>
              </button>

              {deleted && (
                <button
                  type="button"
                  onClick={() => onRestore(session.id)}
                  title="Restore"
                  className="absolute right-2 top-1/2 hidden -translate-y-1/2 items-center gap-1 rounded-lg border border-white/10 bg-slate-900/90 px-2 py-1 text-[10px] text-emerald-300 hover:border-emerald-400/30 group-hover:flex"
                >
                  <RestoreIcon className="h-3 w-3" />
                  Restore
                </button>
              )}
            </div>
          );
        })}
      </div>

      <p className="mt-3 border-t border-white/[0.07] pt-3 text-[10px] leading-relaxed text-slate-600">
        Audio is processed in memory and never stored. Only text and timings are saved.
        <TrashIcon className="ml-1 inline h-3 w-3" />
      </p>
    </aside>
  );
}
