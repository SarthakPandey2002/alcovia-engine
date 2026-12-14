import type { Db, Queryable } from '../db.js';

export interface Job {
  id: number; kind: string; student_id: string | null; run_at: Date; status: string;
  attempts: number; dedupe_key: string; payload: any; last_error: string | null;
}

/** Idempotent scheduling: the same dedupe_key can never create a second job. */
export async function enqueueJob(
  q: Queryable,
  j: { kind: string; studentId?: string | null; runAt: Date; dedupeKey: string; payload?: object; now: Date },
): Promise<boolean> {
  const r = await q.query(
    `insert into jobs(kind, student_id, run_at, dedupe_key, payload, created_at)
     values ($1,$2,$3,$4,$5::jsonb,$6) on conflict (dedupe_key) do nothing`,
    [j.kind, j.studentId ?? null, j.runAt, j.dedupeKey, JSON.stringify(j.payload ?? {}), j.now],
  );
  return r.rowCount > 0;
}

const LEASE_MS = 2 * 60_000;

/**
 * Claim due jobs. FOR UPDATE SKIP LOCKED lets several workers run safely; the lease means a job
 * claimed by a process that crashed becomes claimable again once the lease expires.
 */
export async function claimJobs(db: Db, now: Date, limit = 20): Promise<Job[]> {
  // One statement is already atomic: no explicit transaction (saves a BEGIN and a COMMIT round trip per tick).
  const r = await db.query<Job>(
    `update jobs set status='running', attempts = attempts + 1, lease_until = $2
      where id in (
        select id from jobs
         where (status='pending' and run_at <= $1) or (status='running' and lease_until < $1)
         order by run_at, id limit $3 for update skip locked)
      returning *`,
    [now, new Date(now.getTime() + LEASE_MS), limit],
  );
  return r.rows;
}

export async function finishJob(q: Queryable, id: number, now: Date, status: 'done' | 'cancelled') {
  await q.query(`update jobs set status=$2, finished_at=$3, lease_until=null where id=$1`, [id, status, now]);
}

export async function failJob(db: Db, job: Job, now: Date, err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  const dead = job.attempts >= 5;
  await db.query(
    `update jobs set status=$2, last_error=$3, run_at=$4, lease_until=null where id=$1`,
    [job.id, dead ? 'dead' : 'pending', msg.slice(0, 500), new Date(now.getTime() + Math.min(2 ** job.attempts, 60) * 60_000)],
  );
}

export async function cancelJobs(q: Queryable, studentId: string, kind: string, step?: string) {
  await q.query(
    `update jobs set status='cancelled' where student_id=$1 and kind=$2 and status in ('pending','running')
       and ($3::text is null or payload->>'step' = $3)`,
    [studentId, kind, step ?? null],
  );
}
