import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Queryable {
  query<T = any>(sql: string, params?: any[]): Promise<{ rows: T[]; rowCount: number }>;
}
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  kind: 'pg' | 'pglite';
  /** pg only: lets tests open a second, independent connection pool to the same database/schema. */
  meta?: { url: string; schema?: string };
}

/**
 * Production / hosted: DATABASE_URL (Neon or any Postgres) via node-postgres.
 * Local / tests: PGlite, which is real Postgres compiled to WASM and needs no install.
 * Both speak the same SQL, so the app code is identical.
 */
export async function openDb(opts: { url?: string; dataDir?: string; schema?: string } = {}): Promise<Db> {
  let url = opts.url ?? process.env.DATABASE_URL;
  if (url) {
    const pg = (await import('pg')).default;
    url = tidyUrl(url, !!opts.schema);
    pg.types.setTypeParser(20, (v: string) => Number(v)); // int8 -> number (counts)
    pg.types.setTypeParser(1700, (v: string) => Number(v)); // numeric -> number
    // Optional schema: tests run inside a throwaway schema of a real database (e.g. Neon) without touching app data.
    if (opts.schema) {
      if (!/^[a-z_][a-z0-9_]*$/.test(opts.schema)) throw new Error('invalid schema name');
      const boot = new pg.Pool({ connectionString: url, max: 1 });
      await boot.query(`create schema if not exists ${opts.schema}`);
      await boot.end();
    }
    const pool = new pg.Pool({
      connectionString: url, max: 10,
      keepAlive: true,                 // keep idle sockets alive through NATs / the hosted database's proxy
      connectionTimeoutMillis: 15_000, // never wait forever for a connection
      query_timeout: 60_000,           // a stuck query fails loudly instead of hanging a request
      ...(opts.schema ? { options: `-c search_path=${opts.schema}` } : {}),
    });
    // Hosted Postgres (Neon) closes idle connections. The pool reports that as an 'error' event on the idle client;
    // with no listener Node treats it as fatal and the WHOLE SERVER dies. The pool simply replaces the dead client.
    pool.on('error', (e: Error) => console.warn('database: idle connection dropped, it will be replaced —', e.message));
    const connErr = (e: any) => ['ECONNRESET', 'EPIPE', 'ETIMEDOUT'].includes(e?.code) || /Connection terminated|connection closed/i.test(e?.message ?? '');
    return {
      kind: 'pg',
      meta: { url, schema: opts.schema },
      async query(sql, params) {
        let r;
        try { r = await pool.query(sql, params); }
        catch (e) {
          // A pooled connection can already be dead. Reads are safe to repeat once on a fresh one.
          if (!connErr(e) || !/^\s*(select|with)\b/i.test(sql)) throw e;
          r = await pool.query(sql, params);
        }
        return { rows: r.rows, rowCount: r.rowCount ?? 0 };
      },
      async tx(fn) {
        let c = await pool.connect();
        try { await c.query('BEGIN'); }
        catch (e) {
          // Nothing has run yet, so retrying on a fresh connection is safe.
          c.release(e as Error);
          if (!connErr(e)) throw e;
          c = await pool.connect();
          await c.query('BEGIN').catch((e2: Error) => { c.release(e2); throw e2; });
        }
        try {
          const q: Queryable = {
            async query(sql, params) {
              const r = await c.query(sql, params);
              return { rows: r.rows, rowCount: r.rowCount ?? 0 };
            },
          };
          const out = await fn(q);
          await c.query('COMMIT');
          return out;
        } catch (e) {
          await c.query('ROLLBACK').catch(() => {});
          throw e;
        } finally {
          c.release();
        }
      },
      close: () => pool.end(),
    };
  }

  const { PGlite } = await import('@electric-sql/pglite');
  // dataDir '' => purely in-memory (tests). Otherwise the database lives in memory and is persisted as an
  // ATOMIC snapshot file (write temp + rename). A hard kill can lose the last few seconds but can never corrupt it;
  // a live on-disk Postgres folder can (and did) on Windows.
  const dir = opts.dataDir === undefined ? '.data' : opts.dataDir;
  const snapFile = dir ? path.join(dir, 'snapshot.tar.gz') : null;
  if (dir) fs.mkdirSync(dir, { recursive: true });

  let lite: InstanceType<typeof PGlite>;
  const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
  if (snapFile && fs.existsSync(snapFile)) {
    try {
      lite = await PGlite.create({ loadDataDir: new Blob([fs.readFileSync(snapFile)]) });
    } catch (e) {
      const aside = `${snapFile}.damaged-${stamp()}`;
      fs.renameSync(snapFile, aside);
      console.warn(`\n!! Could not load the saved local database (${(e as Error).message}). Set it aside as ${aside} and started a fresh one.\n`);
      lite = await PGlite.create();
    }
  } else lite = await PGlite.create();

  let changes = 0; // rows written since the last snapshot
  const isWrite = (sql: string) => !/^\s*(select|with|show|explain)\b/i.test(sql);
  const wrap = (x: { query: (sql: string, params?: any[]) => Promise<any> }): Queryable => ({
    async query(sql, params) {
      const r = await x.query(sql, params);
      const n = r.affectedRows ?? r.rows.length;
      if (isWrite(sql) && n > 0) changes++;
      return { rows: r.rows as any[], rowCount: n };
    },
  });

  let saving = false;
  const save = async (force = false) => {
    if (!snapFile || saving || (!force && changes === 0)) return;
    saving = true;
    const before = changes;
    try {
      const file = await lite.dumpDataDir('gzip');
      fs.writeFileSync(snapFile + '.tmp', Buffer.from(await file.arrayBuffer()));
      fs.renameSync(snapFile + '.tmp', snapFile); // atomic replace: the snapshot is always a complete, valid file
      changes = Math.max(0, changes - before);
    } catch (e) {
      console.warn('snapshot failed:', (e as Error).message);
    } finally { saving = false; }
  };
  const timer = snapFile ? setInterval(() => void save(), 5000) : null;
  timer?.unref();

  return {
    kind: 'pglite',
    ...wrap(lite),
    tx: (fn) => lite.transaction((t) => fn(wrap(t as any))),
    async close() { if (timer) clearInterval(timer); await save(true); await lite.close(); },
  };
}

/**
 * - sslmode=require is what pg already does (verify-full); spelling it out silences a deprecation warning.
 * - A schema-scoped connection (tests) needs a startup parameter that Neon's pgbouncer endpoint rejects, so it
 *   uses the direct host: the same hostname without "-pooler".
 */
function tidyUrl(raw: string, direct: boolean): string {
  const u = new URL(raw);
  if (u.searchParams.get('sslmode') === 'require') u.searchParams.set('sslmode', 'verify-full');
  if (direct) u.hostname = u.hostname.replace('-pooler', '');
  return u.toString();
}

export async function migrate(db: Db): Promise<void> {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
  await db.query('create table if not exists schema_migrations (name text primary key)');
  const done = new Set((await db.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name));
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    await db.tx(async (q) => {
      // simple-protocol multi-statement execution
      for (const stmt of splitSql(sql)) await q.query(stmt);
      await q.query('insert into schema_migrations(name) values ($1)', [f]);
    });
  }
}

/** Splits on ';' at end of line, ignoring semicolons in comments. Good enough for our own migrations. */
function splitSql(sql: string): string[] {
  const noComments = sql.replace(/--.*$/gm, '');
  return noComments
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}
