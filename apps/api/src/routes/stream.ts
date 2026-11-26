import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { getSession, insertSegment, updateSession, listSegments } from '../db/repo.js';
import { provider } from '../stt/provider.js';
import { LiveTranscriber } from '../stt/transcriber.js';
import type { LanguageHint } from '../stt/types.js';

const activeSessions = new Set<string>();

interface StreamQuery {
  sessionId?: string;
  language?: string;
}

function send(socket: any, payload: unknown) {
  if (socket.readyState === 1) socket.send(JSON.stringify(payload));
}

export async function streamRoutes(app: FastifyInstance) {
  app.get('/ws/stream', { websocket: true }, (socket, request) => {
    const query = request.query as StreamQuery;
    const sessionId = query.sessionId ?? '';

    void (async () => {
      const session = await getSession(sessionId);
      if (!session) {
        send(socket, { type: 'error', message: 'Session not found', fatal: true });
        socket.close(4404, 'session not found');
        return;
      }
      if (activeSessions.has(sessionId)) {
        send(socket, { type: 'error', message: 'This session is already recording', fatal: true });
        socket.close(4409, 'already recording');
        return;
      }
      activeSessions.add(sessionId);

      let language = (query.language as LanguageHint) ?? (session.language as LanguageHint) ?? 'auto';
      if (!['auto', 'hi', 'en'].includes(language)) language = 'auto';

      let finished = false;
      let titled = session.title !== '' && !session.title.startsWith('Recording ·');

      const transcriber = new LiveTranscriber(provider, language, {
        onPartial({ text, startMs, endMs }) {
          send(socket, { type: 'partial', text, startMs, endMs });
        },
        async onFinal({ text, startMs, endMs, seq, decodeMs, rtf }) {
          const row = await insertSegment({
            sessionId,
            seq,
            text,
            startMs,
            endMs,
            source: provider.status().name,
          });
          send(socket, {
            type: 'final',
            segment: {
              id: Number(row.id),
              seq,
              text,
              startMs,
              endMs,
              source: provider.status().name,
              createdAt: row.created_at,
            },
            decodeMs,
            rtf: Number(rtf.toFixed(2)),
          });

          if (!titled) {
            titled = true;
            const title = text.length > 60 ? `${text.slice(0, 57)}…` : text;
            await updateSession(sessionId, { title }).catch(() => undefined);
            send(socket, { type: 'title', title });
          }
        },
        onError(error) {
          send(socket, { type: 'error', message: error.message });
        },
      });

      await updateSession(sessionId, { status: 'recording', language }).catch(() => undefined);
      send(socket, {
        type: 'ready',
        sessionId,
        language,
        provider: provider.status(),
        settings: {
          sampleRate: 16000,
          silenceMs: config.streaming.silenceMs,
          partialIntervalMs: provider.partialIntervalMs ?? config.streaming.partialIntervalMs,
        },
      });

      const finish = async (reason: 'stopped' | 'disconnected') => {
        if (finished) return;
        finished = true;
        await transcriber.stop();
        const stats = transcriber.getStats();
        const segments = await listSegments(sessionId).catch(() => []);
        const status = segments.length > 0 ? 'completed' : 'aborted';
        await updateSession(sessionId, {
          status,
          duration_ms: stats.elapsedMs,
          speech_ms: Math.round(stats.speechMs),
        }).catch(() => undefined);

        activeSessions.delete(sessionId);
        if (reason === 'stopped') {
          send(socket, { type: 'done', sessionId, status, stats });
          socket.close(1000, 'done');
        }
      };

      socket.on('message', (data: Buffer, isBinary: boolean) => {
        if (isBinary) {
          // Raw little-endian Int16 mono PCM at 16 kHz.
          const view =
            data.byteOffset % 2 === 0
              ? new Int16Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 2))
              : new Int16Array(data);
          transcriber.pushFrame(view);
          return;
        }
        try {
          const msg = JSON.parse(data.toString('utf8')) as { type?: string; language?: string };
          if (msg.type === 'stop') {
            void finish('stopped');
          } else if (msg.type === 'config' && msg.language) {
            const next = msg.language as LanguageHint;
            if (['auto', 'hi', 'en'].includes(next)) {
              language = next;
              transcriber.setLanguage(next);
              void updateSession(sessionId, { language: next }).catch(() => undefined);
              send(socket, { type: 'config', language: next });
            }
          }
        } catch {
          send(socket, { type: 'error', message: 'Malformed control message' });
        }
      });

      socket.on('close', () => {
        void finish('disconnected');
      });

      socket.on('error', () => {
        void finish('disconnected');
      });
    })();
  });
}

export function activeStreamCount() {
  return activeSessions.size;
}
