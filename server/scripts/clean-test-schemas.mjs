// Drops the throwaway test schemas (t_*) created by `TEST_NEON=1` runs. Never touches the "public" app schema.
import pg from 'pg';
try { process.loadEnvFile('.env'); } catch {}
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL not set'); process.exit(1); }
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const { rows } = await pool.query("select nspname from pg_namespace where nspname ~ '^t_[a-z0-9]+$'");
for (const r of rows) await pool.query(`drop schema "${r.nspname}" cascade`);
console.log(`dropped ${rows.length} test schema(s)`);
await pool.end();
