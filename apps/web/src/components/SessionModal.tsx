import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { formatClock, formatDuration, hasDevanagari, relativeTime, wordCount } from '../lib/format';
import { speak } from '../lib/speech';
import type { SessionDetail } from '../lib/types';
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  RestoreIcon,
  SpeakerIcon,
  TrashIcon,
} from './Icons';

interface Props {
  sessionId: string;
  onClose: () => void;
  onChanged: (message: string) => void;
  onCopy: (text: string) => void;
}

export function SessionModal({ sessionId, onClose, onChanged, onCopy }: Props) {
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [titleDraft, setTitleDraft] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [editingSegment, setEditingSegment] = useState<number | null>(null);
  const [segmentDraft, setSegmentDraft] = useState('');
  const [confirmSegment, setConfirmSegment] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<'soft' | 'hard' | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const data = await api.getSession(sessionId);
        setDetail(data);
        setDraftText(data.session.text);
        setTitleDraft(data.session.title);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load this transcript');
      } finally {
        setLoading(false);
      }
    },
    [sessionId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [onClose]);

  if (loading && !detail) {
    return (
      <Shell onClose={onClose}>
        <div className="space-y-3 p-6">
          <div className="h-8 w-2/3 animate-pulse rounded-lg bg-white/5" />
          <div className="h-40 animate-pulse rounded-xl bg-white/5" />
        </div>
      </Shell>
    );
  }

  if (error || !detail) {
    return (
      <Shell onClose={onClose}>
        <div className="p-8 text-center text-sm text-rose-300">{error ?? 'Transcript not found'}</div>
      </Shell>
    );
  }

  const { session, segments, revisions } = detail;
  const dirty = draftText !== session.text;
  const deleted = Boolean(session.deletedAt);
  const words = wordCount(session.text);

  async function run(task: () => Promise<void>, message?: string) {
    setBusy(true);
    try {
      await task();
      if (message) onChanged(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  const saveText = () =>
    run(async () => {
      const next = await api.patchSession(sessionId, { fullText: draftText });
      setDetail(next);
      setDraftText(next.session.text);
    }, 'Transcript updated — previous version saved as a revision');

  const saveTitle = () =>
    run(async () => {
      const title = titleDraft.trim();
      if (!title) return;
      const next = await api.patchSession(sessionId, { title });
      setDetail(next);
      setEditingTitle(false);
    }, 'Title updated');

  const saveSegment = (segmentId: number) =>
    run(async () => {
      const text = segmentDraft.trim();
      if (!text) return;
      await api.patchSegment(sessionId, segmentId, text);
      setEditingSegment(null);
      await load(true);
    }, 'Segment updated');

  const removeSegment = (segmentId: number) =>
    run(async () => {
      await api.deleteSegment(sessionId, segmentId);
      setConfirmSegment(null);
      await load(true);
    }, 'Segment deleted');

  const restoreVersion = (version: number) =>
    run(async () => {
      const next = await api.restoreRevision(sessionId, version);
      setDetail(next);
      setDraftText(next.session.text);
    }, 'Revision restored');

  const deleteSession = () =>
    run(async () => {
      await api.deleteSession(sessionId, confirmDelete === 'hard');
      setConfirmDelete(null);
      onChanged(confirmDelete === 'hard' ? 'Transcript permanently deleted' : 'Transcript moved to deleted');
      onClose();
    });

  const restoreSession = () =>
    run(async () => {
      await api.restoreSession(sessionId);
      await load(true);
    }, 'Transcript restored');

  return (
    <Shell onClose={onClose}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.07] p-5">
        <div className="min-w-0 flex-1">
          {editingTitle ? (
            <div className="flex items-center gap-2">
              <input
                autoFocus
                value={titleDraft}
                onChange={(event) => setTitleDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void saveTitle();
                  if (event.key === 'Escape') setEditingTitle(false);
                }}
                maxLength={200}
                className="w-full rounded-lg border border-emerald-400/30 bg-black/30 px-2 py-1 text-lg font-semibold text-white outline-none"
              />
              <button type="button" className="icon-btn" onClick={() => void saveTitle()} disabled={busy}>
                <CheckIcon className="h-4 w-4" />
              </button>
              <button type="button" className="icon-btn" onClick={() => setEditingTitle(false)}>
                <CloseIcon className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-start gap-2">
              <h3 className="truncate text-lg font-semibold text-white" title={session.title}>
                {session.title || 'Untitled recording'}
              </h3>
              <button type="button" className="icon-btn mt-0.5" title="Rename" onClick={() => setEditingTitle(true)}>
                <EditIcon className="h-4 w-4" />
              </button>
            </div>
          )}

          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="chip">{session.language === 'auto' ? 'auto-detect' : session.language}</span>
            <span className="chip">{session.provider}</span>
            <span className="chip">{formatDuration(session.durationMs)}</span>
            <span className="chip">{words} words</span>
            <span className="chip">{new Date(session.createdAt).toLocaleString('en-IN')}</span>
            {deleted && <span className="chip chip-bad">deleted</span>}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button type="button" className="icon-btn" title="Copy" onClick={() => onCopy(session.text)}>
            <CopyIcon className="h-4 w-4" />
          </button>
          <button type="button" className="icon-btn" title="Read aloud" onClick={() => speak(session.text)}>
            <SpeakerIcon className="h-4 w-4" />
          </button>
          <button type="button" className="icon-btn" title="Close" onClick={onClose}>
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 gap-5 overflow-y-auto p-5 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="min-w-0">
          <div className="mb-2 flex items-center justify-between">
            <h4 className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">Segments</h4>
            <span className="text-[11px] text-slate-600">{segments.length} saved</span>
          </div>

          {segments.length === 0 && (
            <p className="rounded-xl border border-dashed border-white/10 px-4 py-8 text-center text-xs text-slate-500">
              No finalized segments — this recording may have been aborted.
            </p>
          )}

          <div className="space-y-1.5">
            {segments.map((segment) => (
              <div
                key={segment.id}
                className="group rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2 transition hover:border-white/15"
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] text-slate-600">
                    {formatClock(segment.startMs)} – {formatClock(segment.endMs)}
                  </span>
                  <div className="flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
                    <button
                      type="button"
                      className="icon-btn h-6 w-6"
                      title="Edit segment"
                      onClick={() => {
                        setEditingSegment(segment.id);
                        setSegmentDraft(segment.text);
                      }}
                    >
                      <EditIcon className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn h-6 w-6 hover:text-rose-300"
                      title="Delete segment"
                      onClick={() => setConfirmSegment(segment.id)}
                    >
                      <TrashIcon className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {editingSegment === segment.id ? (
                  <div>
                    <textarea
                      autoFocus
                      value={segmentDraft}
                      onChange={(event) => setSegmentDraft(event.target.value)}
                      rows={2}
                      className="w-full resize-y rounded-lg border border-emerald-400/30 bg-black/30 px-2 py-1.5 text-sm text-white outline-none"
                    />
                    <div className="mt-1.5 flex gap-2">
                      <button
                        type="button"
                        disabled={busy || !segmentDraft.trim()}
                        onClick={() => void saveSegment(segment.id)}
                        className="rounded-md bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-emerald-950 disabled:opacity-40"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingSegment(null)}
                        className="rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-slate-300"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className={`text-sm leading-relaxed text-slate-200 ${hasDevanagari(segment.text) ? 'devanagari' : ''}`}>
                    {segment.text}
                  </p>
                )}

                {confirmSegment === segment.id && (
                  <div className="mt-2 flex items-center gap-2 rounded-lg border border-rose-500/25 bg-rose-500/10 px-2 py-1.5 text-[11px] text-rose-200">
                    Delete this segment?
                    <button type="button" className="ml-auto font-semibold underline" onClick={() => void removeSegment(segment.id)}>
                      Yes
                    </button>
                    <button type="button" className="underline" onClick={() => setConfirmSegment(null)}>
                      No
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="mt-5">
            <div className="mb-2 flex items-center justify-between">
              <h4 className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">Full transcript</h4>
              {dirty && <span className="text-[11px] text-amber-300">unsaved changes</span>}
            </div>
            <textarea
              value={draftText}
              onChange={(event) => setDraftText(event.target.value)}
              rows={6}
              className={`w-full resize-y rounded-xl border border-white/10 bg-black/25 p-3 text-sm leading-relaxed text-slate-200 outline-none transition focus:border-emerald-400/40 ${
                hasDevanagari(draftText) ? 'devanagari' : ''
              }`}
              placeholder="Transcript is empty…"
            />
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                disabled={!dirty || busy}
                onClick={() => void saveText()}
                className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-emerald-950 transition hover:bg-emerald-400 disabled:opacity-40"
              >
                Save transcript
              </button>
              <button
                type="button"
                disabled={!dirty}
                onClick={() => setDraftText(session.text)}
                className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300 disabled:opacity-40"
              >
                Reset
              </button>
              <span className="ml-auto text-[10px] text-slate-600">Saving keeps the old text as a revision</span>
            </div>
          </div>
        </div>

        <div className="min-w-0">
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">Revisions</h4>
          {revisions.length === 0 ? (
            <p className="rounded-xl border border-dashed border-white/10 px-3 py-5 text-center text-[11px] text-slate-600">
              No edits yet. Every save creates a restorable revision.
            </p>
          ) : (
            <ol className="space-y-1.5">
              {revisions.map((revision) => (
                <li key={revision.version} className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-2.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] text-slate-500">v{revision.version}</span>
                    <span className="rounded-full border border-white/10 px-1.5 py-0.5 text-[9px] uppercase text-slate-400">
                      {revision.editKind}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] text-slate-500">
                    {revision.text.slice(0, 120) || '(empty)'}
                  </p>
                  <div className="mt-1 flex items-center justify-between">
                    <span className="text-[10px] text-slate-600">{relativeTime(revision.createdAt)}</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void restoreVersion(revision.version)}
                      className="flex items-center gap-1 text-[10px] font-medium text-emerald-300 hover:text-emerald-200 disabled:opacity-40"
                    >
                      <RestoreIcon className="h-3 w-3" />
                      Restore
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          )}

          <div className="mt-5 border-t border-white/[0.07] pt-4">
            {deleted ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void restoreSession()}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-400/25 bg-emerald-400/10 px-3 py-2 text-xs font-medium text-emerald-200"
              >
                <RestoreIcon className="h-3.5 w-3.5" />
                Restore from deleted
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete('soft')}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/25 bg-rose-500/5 px-3 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/10"
              >
                <TrashIcon className="h-3.5 w-3.5" />
                Delete transcript
              </button>
            )}

            {confirmDelete && (
              <div className="mt-2 rounded-xl border border-rose-500/25 bg-rose-500/10 p-2.5 text-[11px] text-rose-200">
                <p>
                  {confirmDelete === 'hard'
                    ? 'Delete permanently? Segments, revisions and text are removed from MySQL.'
                    : 'Move to deleted? You can restore it from the history panel.'}
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void deleteSession()}
                    className="rounded-md bg-rose-500 px-2.5 py-1 font-semibold text-white disabled:opacity-40"
                  >
                    {confirmDelete === 'hard' ? 'Delete forever' : 'Delete'}
                  </button>
                  <button type="button" onClick={() => setConfirmDelete(null)} className="rounded-md border border-white/10 px-2.5 py-1">
                    Cancel
                  </button>
                  {confirmDelete === 'soft' && (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete('hard')}
                      className="ml-auto text-[10px] underline"
                    >
                      Delete permanently instead
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </Shell>
  );
}

function Shell({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6">
      <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm" onClick={onClose} aria-hidden />
      <div className="panel relative z-10 flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden shadow-2xl">
        {children}
      </div>
    </div>
  );
}
