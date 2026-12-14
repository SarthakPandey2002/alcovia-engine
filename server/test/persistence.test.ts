import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'alcovia-persist-'));

describe('local database persistence (atomic snapshots)', () => {
  it('survives a clean shutdown', async () => {
    const dir = tmp();
    const a = await openDb({ dataDir: dir });
    await a.query('create table t(x int)'); await a.query('insert into t values (42)');
    await a.close();
    const b = await openDb({ dataDir: dir });
    expect((await b.query('select x from t')).rows[0].x).toBe(42);
    await b.close();
  });

  it('survives a hard kill: the periodic snapshot is a complete file, never a half-written database', async () => {
    const dir = tmp();
    const a = await openDb({ dataDir: dir });
    await a.query('create table t(x int)'); await a.query('insert into t values (7)');
    // wait for the 5s snapshot timer to write the file (poll, so a loaded machine can't make this flaky); then "kill" = never call close()
    const snap = path.join(dir, 'snapshot.tar.gz');
    for (let i = 0; i < 100 && !fs.existsSync(snap); i++) await new Promise((r) => setTimeout(r, 250));
    expect(fs.existsSync(snap)).toBe(true);
    const b = await openDb({ dataDir: dir });
    expect((await b.query('select x from t')).rows[0].x).toBe(7);
    await b.close(); await a.close();
  }, 60000);

  it('a corrupted snapshot is set aside (not deleted) and the app starts fresh instead of crashing', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'snapshot.tar.gz'), 'this is not a database');
    const db = await openDb({ dataDir: dir });
    expect((await db.query('select 1 as one')).rows[0].one).toBe(1);
    expect(fs.readdirSync(dir).some((f) => f.includes('.damaged-'))).toBe(true);
    await db.close();
  }, 30000);
});
