// Connectivity check. Prints the host and server version only, never the credentials.
import pg from 'pg';
try { process.loadEnvFile('.env'); } catch {}
const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is not set (server/.env)'); process.exit(1); }
const u = new URL(url);
console.log('host:', u.hostname, '| db:', u.pathname.slice(1), '| pooler:', /-pooler/.test(u.hostname));
const pool = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 15000 });
try {
  const t0 = Date.now();
  const r = await pool.query('select version() as v, current_database() as db');
  console.log('connected in', Date.now() - t0, 'ms |', r.rows[0].v.split(' on ')[0]);
  const t = await pool.query("select count(*)::int as n from information_schema.tables where table_schema='public'");
  console.log('tables already in public schema:', t.rows[0].n);
} catch (e) { console.error('FAILED:', e.code ?? '', e.message); process.exitCode = 1; }
await pool.end();
