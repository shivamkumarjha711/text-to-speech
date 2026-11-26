import type { PoolConnection } from 'mysql2/promise';
import { execute, first, query, withTx } from './pool.js';
import { ulid } from '../lib/ids.js';

export interface SessionRow {
  id: string;
  title: string;
  language: string;
  provider: string;
  model: string;
  status: 'recording' | 'completed' | 'aborted';
  duration_ms: number;
  speech_ms: number;
  full_text: string;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

export interface SegmentRow {
  id: number;
  session_id: string;
  seq: number;
  text: string;
  start_ms: number;
  end_ms: number;
  is_final: number;
  source: string;
  created_at: Date;
}

export interface RevisionRow {
  id: number;
  session_id: string;
  version: number;
  full_text: string;
  edit_kind: string;
  note: string | null;
  created_at: Date;
}

export async function createSession(input: {
  title?: string;
  language?: string;
  provider: string;
  model: string;
}): Promise<SessionRow> {
  const id = ulid();
  const title = input.title?.trim() || defaultTitle();
  await execute(
    `INSERT INTO sessions (id, title, language, provider, model, status, full_text)
     VALUES (?, ?, ?, ?, ?, 'recording', '')`,
    [id, title, input.language ?? 'auto', input.provider, input.model],
  );
  return (await getSession(id))!;
}

export function defaultTitle(now = new Date()): string {
  const stamp = now.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `Recording · ${stamp}`;
}

export async function getSession(id: string, includeDeleted = false): Promise<SessionRow | null> {
  return first<SessionRow>(
    `SELECT * FROM sessions WHERE id = ? ${includeDeleted ? '' : 'AND deleted_at IS NULL'}`,
    [id],
  );
}

export async function listSessions(options: {
  q?: string;
  limit: number;
  cursor?: string;
  status?: string;
  includeDeleted?: boolean;
}): Promise<{ items: SessionRow[]; nextCursor: string | null }> {
  const where: string[] = [];
  const params: unknown[] = [];

  if (!options.includeDeleted) where.push('deleted_at IS NULL');
  if (options.status) {
    where.push('status = ?');
    params.push(options.status);
  }
  if (options.q) {
    where.push('(title LIKE ? OR full_text LIKE ?)');
    const like = `%${options.q}%`;
    params.push(like, like);
  }
  if (options.cursor) {
    const decoded = decodeCursor(options.cursor);
    if (decoded) {
      where.push('(created_at < ? OR (created_at = ? AND id < ?))');
      params.push(decoded.createdAt, decoded.createdAt, decoded.id);
    }
  }

  const limit = Math.min(Math.max(options.limit, 1), 100);
  const sql = `SELECT * FROM sessions
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY created_at DESC, id DESC
    LIMIT ${limit + 1}`;

  const rows = await query<SessionRow>(sql, params);
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: hasMore && last ? encodeCursor(last) : null,
  };
}

function encodeCursor(row: SessionRow): string {
  return Buffer.from(`${new Date(row.created_at).toISOString()}|${row.id}`).toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } | null {
  try {
    const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
    if (!iso || !id) return null;
    return { createdAt: new Date(iso), id };
  } catch {
    return null;
  }
}

export async function updateSession(
  id: string,
  patch: Partial<Pick<SessionRow, 'title' | 'language' | 'status' | 'duration_ms' | 'speech_ms' | 'full_text'>>,
): Promise<SessionRow | null> {
  const keys = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
  if (keys.length === 0) return getSession(id, true);
  const sets = keys.map((k) => `${k} = ?`).join(', ');
  const values = keys.map((k) => (patch as Record<string, unknown>)[k]);
  await execute(`UPDATE sessions SET ${sets} WHERE id = ?`, [...values, id]);
  return getSession(id, true);
}

export async function softDeleteSession(id: string): Promise<boolean> {
  const result = await execute('UPDATE sessions SET deleted_at = NOW(3) WHERE id = ? AND deleted_at IS NULL', [id]);
  return result.affectedRows > 0;
}

export async function restoreSession(id: string): Promise<boolean> {
  const result = await execute('UPDATE sessions SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL', [id]);
  return result.affectedRows > 0;
}

export async function purgeSession(id: string): Promise<boolean> {
  const result = await execute('DELETE FROM sessions WHERE id = ?', [id]);
  return result.affectedRows > 0;
}

export async function listSegments(sessionId: string): Promise<SegmentRow[]> {
  return query<SegmentRow>('SELECT * FROM segments WHERE session_id = ? ORDER BY seq ASC', [sessionId]);
}

export async function insertSegment(input: {
  sessionId: string;
  seq: number;
  text: string;
  startMs: number;
  endMs: number;
  source: string;
}): Promise<SegmentRow> {
  return withTx(async (conn) => {
    const [result] = await conn.query(
      `INSERT INTO segments (session_id, seq, text, start_ms, end_ms, is_final, source)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
      [input.sessionId, input.seq, input.text, input.startMs, input.endMs, input.source],
    );
    // The denormalized transcript is what search and the history list read,
    // so it has to be updated in the same transaction as the segment.
    await recomputeFullText(input.sessionId, conn);
    const [rows] = await conn.query('SELECT * FROM segments WHERE id = ?', [
      (result as { insertId: number }).insertId,
    ]);
    return (rows as SegmentRow[])[0]!;
  });
}

async function recomputeFullText(sessionId: string, conn?: PoolConnection): Promise<string> {
  const sql = 'SELECT text FROM segments WHERE session_id = ? ORDER BY seq ASC';
  const rows = conn
    ? ((await conn.query(sql, [sessionId]))[0] as { text: string }[])
    : await query<{ text: string }>(sql, [sessionId]);
  const full = rows.map((r) => r.text).join(' ');
  if (conn) {
    await conn.query('UPDATE sessions SET full_text = ? WHERE id = ?', [full, sessionId]);
  } else {
    await execute('UPDATE sessions SET full_text = ? WHERE id = ?', [full, sessionId]);
  }
  return full;
}

export async function addRevision(
  sessionId: string,
  fullText: string,
  editKind = 'manual',
  note?: string,
): Promise<void> {
  await execute(
    `INSERT INTO revisions (session_id, version, full_text, edit_kind, note)
     SELECT ?, COALESCE(MAX(version), 0) + 1, ?, ?, ? FROM revisions WHERE session_id = ?`,
    [sessionId, fullText, editKind, note ?? null, sessionId],
  );
}

export async function listRevisions(sessionId: string): Promise<RevisionRow[]> {
  return query<RevisionRow>(
    'SELECT * FROM revisions WHERE session_id = ? ORDER BY version DESC LIMIT 50',
    [sessionId],
  );
}

export async function updateSegmentText(
  sessionId: string,
  segmentId: number,
  text: string,
): Promise<string | null> {
  return withTx(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM sessions WHERE id = ? FOR UPDATE', [sessionId]);
    const session = (rows as SessionRow[])[0];
    if (!session) return null;
    const [segRows] = await conn.query('SELECT id FROM segments WHERE id = ? AND session_id = ?', [
      segmentId,
      sessionId,
    ]);
    if ((segRows as unknown[]).length === 0) return null;

    await conn.query(
      'INSERT INTO revisions (session_id, version, full_text, edit_kind) SELECT ?, COALESCE(MAX(version),0)+1, ?, ? FROM revisions WHERE session_id = ?',
      [sessionId, session.full_text, 'segment-edit', sessionId],
    );
    await conn.query('UPDATE segments SET text = ? WHERE id = ? AND session_id = ?', [text, segmentId, sessionId]);
    return recomputeFullText(sessionId, conn);
  });
}

export async function deleteSegment(sessionId: string, segmentId: number): Promise<string | null> {
  return withTx(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM sessions WHERE id = ? FOR UPDATE', [sessionId]);
    const session = (rows as SessionRow[])[0];
    if (!session) return null;
    const [res] = await conn.query('DELETE FROM segments WHERE id = ? AND session_id = ?', [segmentId, sessionId]);
    if ((res as { affectedRows: number }).affectedRows === 0) return null;

    await conn.query(
      'INSERT INTO revisions (session_id, version, full_text, edit_kind) SELECT ?, COALESCE(MAX(version),0)+1, ?, ? FROM revisions WHERE session_id = ?',
      [sessionId, session.full_text, 'segment-delete', sessionId],
    );
    return recomputeFullText(sessionId, conn);
  });
}

/** Replace the whole transcript: old text goes to history, segments collapse into one manual segment. */
export async function replaceTranscript(sessionId: string, fullText: string): Promise<string | null> {
  return withTx(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM sessions WHERE id = ? FOR UPDATE', [sessionId]);
    const session = (rows as SessionRow[])[0];
    if (!session) return null;

    await conn.query(
      'INSERT INTO revisions (session_id, version, full_text, edit_kind) SELECT ?, COALESCE(MAX(version),0)+1, ?, ? FROM revisions WHERE session_id = ?',
      [sessionId, session.full_text, 'replace', sessionId],
    );
    await conn.query('DELETE FROM segments WHERE session_id = ?', [sessionId]);
    const text = fullText.trim();
    if (text) {
      await conn.query(
        `INSERT INTO segments (session_id, seq, text, start_ms, end_ms, is_final, source)
         VALUES (?, 1, ?, 0, ?, 1, 'manual')`,
        [sessionId, text, session.duration_ms],
      );
    }
    await conn.query('UPDATE sessions SET full_text = ? WHERE id = ?', [text, sessionId]);
    return text;
  });
}

export async function restoreRevision(sessionId: string, version: number): Promise<string | null> {
  return withTx(async (conn) => {
    const [revRows] = await conn.query('SELECT * FROM revisions WHERE session_id = ? AND version = ?', [
      sessionId,
      version,
    ]);
    const revision = (revRows as RevisionRow[])[0];
    if (!revision) return null;

    const [rows] = await conn.query('SELECT * FROM sessions WHERE id = ? FOR UPDATE', [sessionId]);
    const session = (rows as SessionRow[])[0];
    if (!session) return null;

    await conn.query(
      'INSERT INTO revisions (session_id, version, full_text, edit_kind, note) SELECT ?, COALESCE(MAX(version),0)+1, ?, ?, ? FROM revisions WHERE session_id = ?',
      [sessionId, session.full_text, 'restore', `restored v${version}`, sessionId],
    );
    await conn.query('DELETE FROM segments WHERE session_id = ?', [sessionId]);
    if (revision.full_text.trim()) {
      await conn.query(
        `INSERT INTO segments (session_id, seq, text, start_ms, end_ms, is_final, source)
         VALUES (?, 1, ?, 0, ?, 1, 'manual')`,
        [sessionId, revision.full_text.trim(), session.duration_ms],
      );
    }
    await conn.query('UPDATE sessions SET full_text = ? WHERE id = ?', [revision.full_text, sessionId]);
    return revision.full_text;
  });
}

export async function globalStats(): Promise<{
  sessions: number;
  completed: number;
  words: number;
  speechMs: number;
}> {
  const row = await first<{ sessions: number; completed: number; words: number; speechMs: number }>(
    `SELECT
       COUNT(*) AS sessions,
       SUM(status = 'completed') AS completed,
       SUM(CHAR_LENGTH(TRIM(full_text)) - CHAR_LENGTH(REPLACE(TRIM(full_text), ' ', '')) + IF(CHAR_LENGTH(TRIM(full_text)) > 0, 1, 0)) AS words,
       COALESCE(SUM(speech_ms), 0) AS speechMs
     FROM sessions
     WHERE deleted_at IS NULL`,
  );
  return {
    sessions: Number(row?.sessions ?? 0),
    completed: Number(row?.completed ?? 0),
    words: Number(row?.words ?? 0),
    speechMs: Number(row?.speechMs ?? 0),
  };
}
