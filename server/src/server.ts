import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { openDb, migrate } from './db.js';
import { seed } from './seed.js';
import { Clock } from './clock.js';
import { registerRoutes } from './routes.js';
import { startWorker, tick } from './worker.js';
import type { App } from './app.js';

// Load server/.env if present (DATABASE_URL, ADMIN_TOKEN, ...). Real environment variables win.
try { process.loadEnvFile('.env'); } catch { /* no .env file: fine */ }

const PORT = Number(process.env.PORT ?? 4000);
// Links we send must point at the PUBLIC address. Render provides RENDER_EXTERNAL_URL automatically.
const BASE_URL = (process.env.BASE_URL ?? process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${PORT}`).replace(/\/$/, '');

async function main() {
  const db = await openDb();
  await migrate(db);
  await seed(db);
  const app: App = { db, clock: new Clock(db), baseUrl: BASE_URL, webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET ?? 'whsec_demo' };

  const f = Fastify({ logger: { level: 'warn' } });
  await f.register(cors, { origin: true });
  // Keep the raw body: webhook signatures are computed over the exact bytes Razorpay sent.
  f.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    (req as any).rawBody = body;
    try { done(null, body ? JSON.parse(body as string) : {}); } catch (e) { (e as any).statusCode = 400; done(e as Error, undefined); }
  });
  // Clean shutdown matters for the embedded database: killing it mid-write can corrupt its data folder.
  let closing = false;
  const shutdown = async (sig: string) => {
    if (closing) return;
    closing = true;
    console.log(`${sig} received, shutting down...`);
    try { await f.close(); await db.close(); } finally { process.exit(0); }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  registerRoutes(f, app, { adminToken: process.env.ADMIN_TOKEN, simulation: process.env.ENABLE_SIMULATION !== 'false', shutdown: process.env.NODE_ENV === 'production' ? undefined : () => void shutdown('API') });

  const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  if (fs.existsSync(webDist)) {
    await f.register(fastifyStatic, { root: webDist });
    f.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api') || req.url.startsWith('/webhooks')) return reply.code(404).send({ error: 'not found' });
      return reply.sendFile('index.html');
    });
  }

  // Restart recovery needs no special code: the first tick re-claims any job/message whose lease expired.
  await tick(app);
  startWorker(app, Number(process.env.WORKER_INTERVAL_MS ?? 2000));
  await f.listen({ port: PORT, host: '0.0.0.0' });
  console.log(`Alcovia engine on ${BASE_URL}  (db: ${db.kind}${db.kind === 'pg' ? '' : ', local embedded Postgres'})`);
}
main().catch((e) => { console.error(e); process.exit(1); });
