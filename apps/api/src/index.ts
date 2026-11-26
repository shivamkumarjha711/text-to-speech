import fs from 'node:fs';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { config, WEB_DIST } from './config.js';
import { pool, ping } from './db/pool.js';
import { apiRoutes } from './routes/api.js';
import { streamRoutes } from './routes/stream.js';
import { initProvider, provider } from './stt/provider.js';

const app = Fastify({
  logger: {
    level: 'info',
    transport: undefined,
  },
});

await app.register(fastifyWebsocket, {
  options: { maxPayload: 1024 * 1024 },
});

await apiRoutes(app);
await streamRoutes(app);

if (fs.existsSync(WEB_DIST)) {
  await app.register(fastifyStatic, { root: WEB_DIST, prefix: '/', index: ['index.html'] });
  app.setNotFoundHandler((request, reply) => {
    if (request.method === 'GET' && !request.url.startsWith('/api') && !request.url.startsWith('/ws')) {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({ error: 'Not found' });
  });
}

const dbUp = await ping();
if (!dbUp) {
  app.log.error(
    `MySQL is not reachable at ${config.db.host}:${config.db.port}/${config.db.database} — run "npm run migrate" and check .env`,
  );
} else {
  app.log.info(`MySQL connected: ${config.db.user}@${config.db.host}:${config.db.port}/${config.db.database}`);
}

await app.listen({ port: config.port, host: config.host });
app.log.info(`API listening on http://${config.host}:${config.port} (provider: ${provider.name})`);

// Load whisper in the background so the HTTP server answers immediately and the
// UI can show "model loading" instead of a spinner with no explanation.
void initProvider();

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  app.log.info(`${signal} received, shutting down`);
  await app.close().catch(() => undefined);
  await pool.end().catch(() => undefined);
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
