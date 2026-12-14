import type { Queryable } from './db.js';

/**
 * Single source of "now". The offset lives in the database, so a restart does not reset
 * a fast-forwarded demo, and every module sees the same time.
 */
export class Clock {
  constructor(private q: Queryable) {}
  // The offset is read from the database (so every process agrees and restarts keep it), but it is asked for
  // dozens of times per tick: remember it for half a second. Our own writes update it immediately.
  private cached: { v: number; at: number } | null = null;
  async offsetMs(): Promise<number> {
    if (this.cached && Date.now() - this.cached.at < 500) return this.cached.v;
    const r = await this.q.query<{ offset_ms: number }>('select offset_ms from clock where id = 1');
    const v = Number(r.rows[0]?.offset_ms ?? 0);
    this.cached = { v, at: Date.now() };
    return v;
  }
  async now(): Promise<Date> {
    return new Date(Date.now() + (await this.offsetMs()));
  }
  /** Move virtual time so that now() === target (never backwards). */
  async setNow(target: Date): Promise<void> {
    const off = target.getTime() - Date.now();
    await this.q.query('update clock set offset_ms = $1 where id = 1', [off]);
    this.cached = { v: off, at: Date.now() };
  }
  async reset(): Promise<void> {
    await this.q.query('update clock set offset_ms = 0 where id = 1');
    this.cached = { v: 0, at: Date.now() };
  }
}
