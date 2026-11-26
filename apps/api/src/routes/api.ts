import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { WEB_DIST } from '../config.js';
import { ping } from '../db/pool.js';
import {
  createSession,
  deleteSegment,
  getSession,
  globalStats,
  insertSegment,
  listRevisions,
  listSegments,
  listSessions,
  purgeSession,
  replaceTranscript,
  restoreRevision,
  restoreSession,
  softDeleteSession,
  type RevisionRow,
  type SegmentRow,
  type SessionRow,
  updateSession,
  updateSegmentText,
} from '../db/repo.js';
import { provider } from '../stt/provider.js';

const sessionPatch = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  language: z.enum(['auto', 'hi', 'en']).optional(),
  fullText: z.string().max(200_000).optional(),
});

const segmentPatch = z.object({ text: z.string().trim().min(1).max(10_000) });

function dto(row: SessionRow) {
  return {
    id: row.id,
    title: row.title,
    language: row.language,
    provider: row.provider,
    model: row.model,
    status: row.status,
    durationMs: Number(row.duration_ms),
    speechMs: Number(row.speech_ms),
    text: row.full_text,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function segmentDto(row: SegmentRow) {
  return {
    id: Number(row.id),
    seq: Number(row.seq),
    text: row.text,
    startMs: Number(row.start_ms),
    endMs: Number(row.end_ms),
    source: row.source,
    createdAt: row.created_at,
  };
}

function revisionDto(row: RevisionRow) {
  return {
    version: Number(row.version),
    text: row.full_text,
    editKind: row.edit_kind,
    note: row.note,
    createdAt: row.created_at,
  };
}

function badRequest(reply: any, error: z.ZodError) {
  return reply.code(400).send({
    error: 'Invalid request',
    issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  });
}

export async function apiRoutes(app: FastifyInstance) {
  app.get('/api/health', async () => ({
    ok: await ping(),
    stt: provider.status(),
    web: fs.existsSync(WEB_DIST),
    uptimeSec: Math.round(process.uptime()),
  }));

  app.get('/api/stats', async () => globalStats());

  app.get('/api/sessions', async (req, reply) => {
    const parsed = z
      .object({
        q: z.string().trim().max(200).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(30),
        cursor: z.string().optional(),
        status: z.enum(['recording', 'completed', 'aborted']).optional(),
        // z.coerce.boolean turns the string "false" into true, so parse explicitly.
        includeDeleted: z
          .enum(['true', 'false', '1', '0'])
          .optional()
          .transform((value) => value === 'true' || value === '1'),
      })
      .safeParse(req.query);
    if (!parsed.success) return badRequest(reply, parsed.error);

    const { items, nextCursor } = await listSessions({
      q: parsed.data.q || undefined,
      limit: parsed.data.limit,
      cursor: parsed.data.cursor,
      status: parsed.data.status,
      includeDeleted: parsed.data.includeDeleted,
    });
    return { items: items.map(dto), nextCursor };
  });

  app.post('/api/sessions', async (req, reply) => {
    const parsed = z
      .object({
        title: z.string().trim().min(1).max(200).optional(),
        language: z.enum(['auto', 'hi', 'en']).default('auto'),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) return badRequest(reply, parsed.error);

    const status = provider.status();
    const session = await createSession({
      title: parsed.data.title,
      language: parsed.data.language,
      provider: status.name,
      model: status.model,
    });
    return reply.code(201).send(dto(session));
  });

  app.get('/api/sessions/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const session = await getSession(id, true);
    if (!session) return reply.code(404).send({ error: 'Session not found' });
    const [segments, revisions] = await Promise.all([listSegments(id), listRevisions(id)]);
    return {
      session: dto(session),
      segments: segments.map(segmentDto),
      revisions: revisions.map(revisionDto),
    };
  });

  app.patch('/api/sessions/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = sessionPatch.safeParse(req.body ?? {});
    if (!parsed.success) return badRequest(reply, parsed.error);

    const existing = await getSession(id, true);
    if (!existing) return reply.code(404).send({ error: 'Session not found' });

    const { fullText, ...rest } = parsed.data;
    let text: string | null = null;
    if (fullText !== undefined) {
      text = await replaceTranscript(id, fullText);
      if (text === null) return reply.code(404).send({ error: 'Session not found' });
    }

    const updated = await updateSession(id, rest);
    const [segments, revisions] = await Promise.all([listSegments(id), listRevisions(id)]);
    return {
      session: dto(updated!),
      segments: segments.map(segmentDto),
      revisions: revisions.map(revisionDto),
    };
  });

  app.delete('/api/sessions/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { hard } = req.query as { hard?: string };
    if (hard === 'true' || hard === '1') {
      const ok = await purgeSession(id);
      return ok ? { deleted: true, hard: true } : reply.code(404).send({ error: 'Session not found' });
    }
    const ok = await softDeleteSession(id);
    return ok ? { deleted: true, hard: false } : reply.code(404).send({ error: 'Session not found or already deleted' });
  });

  app.post('/api/sessions/:id/restore', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = await restoreSession(id);
    if (!ok) return reply.code(404).send({ error: 'Session not found or not deleted' });
    return { restored: true };
  });

  app.patch('/api/sessions/:id/segments/:segmentId', async (req, reply) => {
    const { id, segmentId } = req.params as { id: string; segmentId: string };
    const parsed = segmentPatch.safeParse(req.body ?? {});
    if (!parsed.success) return badRequest(reply, parsed.error);

    const idNum = Number(segmentId);
    if (!Number.isInteger(idNum)) return reply.code(400).send({ error: 'Invalid segment id' });

    const text = await updateSegmentText(id, idNum, parsed.data.text);
    if (text === null) return reply.code(404).send({ error: 'Segment not found' });
    const session = await getSession(id, true);
    return { session: dto(session!), segments: (await listSegments(id)).map(segmentDto) };
  });

  app.delete('/api/sessions/:id/segments/:segmentId', async (req, reply) => {
    const { id, segmentId } = req.params as { id: string; segmentId: string };
    const idNum = Number(segmentId);
    if (!Number.isInteger(idNum)) return reply.code(400).send({ error: 'Invalid segment id' });

    const text = await deleteSegment(id, idNum);
    if (text === null) return reply.code(404).send({ error: 'Segment not found' });
    const session = await getSession(id, true);
    return { session: dto(session!), segments: (await listSegments(id)).map(segmentDto) };
  });

  app.post('/api/sessions/:id/revisions/:version/restore', async (req, reply) => {
    const { id, version } = req.params as { id: string; version: string };
    const text = await restoreRevision(id, Number(version));
    if (text === null) return reply.code(404).send({ error: 'Revision not found' });
    const session = await getSession(id, true);
    return {
      session: dto(session!),
      segments: (await listSegments(id)).map(segmentDto),
      revisions: (await listRevisions(id)).map(revisionDto),
    };
  });
}
