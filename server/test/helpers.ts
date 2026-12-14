import { openDb, migrate } from '../src/db';
import { Clock } from '../src/clock';
import { seed } from '../src/seed';
import type { App } from '../src/app';
import { sign, handleRazorpay } from '../src/webhooks';

/**
 * TEST_VIA_PG=1 runs the suite through the real node-postgres driver (the production code path, as used
 * with Neon) against a Postgres wire-protocol server, instead of calling PGlite in-process.
 */
export async function makeApp(): Promise<App> {
  let db;
  if (process.env.TEST_NEON) {
    // A REAL hosted Postgres (Neon). Each test file gets its own throwaway schema; drop them with `npm run db:clean-test`.
    try { process.loadEnvFile('.env'); } catch { /* ignore */ }
    if (!process.env.DATABASE_URL) throw new Error('TEST_NEON=1 needs DATABASE_URL (server/.env)');
    db = await openDb({ url: process.env.DATABASE_URL, schema: 't_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) });
  } else if (process.env.TEST_VIA_PG) {
    const { PGlite } = await import('@electric-sql/pglite');
    const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
    const lite = await PGlite.create();
    const port = 55000 + Math.floor(Math.random() * 5000);
    await new PGLiteSocketServer({ db: lite, port, host: '127.0.0.1', maxConnections: 10 } as any).start();
    db = await openDb({ url: `postgres://postgres:postgres@127.0.0.1:${port}/postgres` });
  } else db = await openDb({ dataDir: '' }); // in-memory real Postgres
  await migrate(db);
  await seed(db);
  return { db, clock: new Clock(db), baseUrl: 'http://test', webhookSecret: 'whsec_test' };
}

/** IST wall-clock -> instant */
export const ist = (iso: string) => new Date(new Date(iso + 'Z').getTime() - 330 * 60_000);
export const fmtIst = (d: Date | string) => new Date(new Date(d).getTime() + 330 * 60_000).toISOString().slice(0, 16).replace('T', ' ');

let evt = 0;
export function paymentBody(over: Record<string, string> = {}) {
  return JSON.stringify({
    entity: 'event', event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_' + ++evt, status: 'captured', notes: {
      student_name: 'Aarav Mehta', parent_name: 'Neha Mehta', parent_phone: '+919876543210', parent_email: 'neha@example.com', ...over } } } },
  });
}
export async function pay(app: App, body: string, eventId: string) {
  return handleRazorpay(app, body, sign(app.webhookSecret, body), eventId);
}

export async function q<T = any>(app: App, sql: string, params: any[] = []): Promise<T[]> {
  return (await app.db.query<T>(sql, params)).rows;
}

/** Extract the raw token from the latest message that contains /{path}/<token> */
export async function latestLink(app: App, studentId: string, path: 'form' | 'apk'): Promise<string> {
  const rows = await q<{ body: string }>(app, `select body from notifications where student_id=$1 and body like $2 order by created_at desc limit 1`, [studentId, `%/${path}/%`]);
  const m = new RegExp(`/${path}/([A-Za-z0-9_-]+)`).exec(rows[0].body);
  return m![1];
}
