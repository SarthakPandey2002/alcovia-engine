import type { App } from './app.js';
import { claimJobs, failJob, type Job } from './domain/jobs.js';
import { dispatchDue } from './notify.js';
import { handleReminder } from './domain/steps.js';
import { handleDailyCheck, handleParentNudge, handleSessionCheck, handleSessionReminder } from './domain/monitoring.js';
import { getConfig } from './config.js';
import { istTimeOnDayOf } from './time.js';

type Handler = (app: App, q: any, job: Job, now: Date) => Promise<void>;
const HANDLERS: Record<string, Handler> = {
  reminder: handleReminder,
  daily_check: handleDailyCheck,
  parent_nudge: handleParentNudge,
  session_check: handleSessionCheck,
  session_reminder: handleSessionReminder,
};

/**
 * Each job runs in ONE transaction together with the job's own "done" mark, so a crash
 * mid-handler rolls back everything: the job is simply picked up again after its lease expires
 * and (thanks to dedupe keys) produces exactly the same effects once.
 */
async function runJob(app: App, job: Job, now: Date) {
  const h = HANDLERS[job.kind];
  try {
    if (!h) throw new Error(`no handler for job kind ${job.kind}`);
    await app.db.tx((q) => h(app, q, job, now));
  } catch (e) {
    await failJob(app.db, job, now, e);
  }
}

/**
 * Different students' jobs are independent, so run them side by side (each in its own transaction);
 * one student's jobs still run one after another, in order.
 */
async function runJobs(app: App, jobs: Job[], now: Date) {
  const groups = new Map<string, Job[]>();
  for (const j of jobs) { const k = j.student_id ?? `job:${j.id}`; groups.set(k, [...(groups.get(k) ?? []), j]); }
  const queue = [...groups.values()];
  const lane = async () => { for (let g = queue.shift(); g; g = queue.shift()) for (const j of g) await runJob(app, j, now); };
  await Promise.all(Array.from({ length: Math.min(8, queue.length) }, lane));
}

let chain: Promise<unknown> = Promise.resolve();
/** Serialise ticks inside one process (a timer tick and a manual fast-forward must not interleave). */
export function tick(app: App): Promise<number> {
  const run = chain.then(() => tickInner(app));
  chain = run.catch(() => {});
  return run;
}

export async function tickInner(app: App): Promise<number> {
  let total = 0;
  for (let i = 0; i < 100; i++) {
    const now = await app.clock.now();
    const jobs = await claimJobs(app.db, now);
    await runJobs(app, jobs, now);
    const sent = await dispatchDue(app, now);
    const n = jobs.length + sent;
    total += n;
    if (!n) break;
  }
  return total;
}

/** Earliest moment anything becomes due (job or message). */
export async function nextDueTime(app: App): Promise<Date | null> {
  const r = await app.db.query<{ t: Date | null }>(
    `select least(
       (select min(case when status='running' then lease_until else run_at end) from jobs where status in ('pending','running')),
       (select min(case when status='sending' then lease_until else next_attempt_at end) from notifications where status in ('queued','sending'))
     ) as t`);
  return r.rows[0].t ? new Date(r.rows[0].t) : null;
}

/**
 * FAST-FORWARD. Instead of jumping the clock and running everything "late", we step through every
 * due moment in order, exactly as a real server would experience those hours. So a 30h jump yields
 * the same reminders, quiet-hour delays and escalation a real 30 hours would.
 */
export async function advanceTo(app: App, target: Date): Promise<{ steps: number }> {
  let steps = 0;
  for (; steps < 5000; steps++) {
    const now = await app.clock.now();
    const next = await nextDueTime(app);
    if (!next || next.getTime() > target.getTime()) break;
    if (next.getTime() > now.getTime()) await app.clock.setNow(next);
    const handled = await tick(app);
    if (!handled && next.getTime() <= now.getTime()) break; // nothing was claimable; avoid spinning
  }
  if ((await app.clock.now()).getTime() < target.getTime()) await app.clock.setNow(target);
  await tick(app);
  return { steps };
}

export async function advanceBy(app: App, ms: number) {
  return advanceTo(app, new Date((await app.clock.now()).getTime() + ms));
}

/** Jump to the next time the sending window opens (next 08:00 IST by default). */
export async function advanceToWindowOpen(app: App) {
  const cfg = await getConfig(app.db);
  const now = await app.clock.now();
  let t = istTimeOnDayOf(now, cfg.window_start);
  if (t.getTime() <= now.getTime()) t = new Date(t.getTime() + 24 * 3600_000);
  return advanceTo(app, t);
}

export function startWorker(app: App, everyMs = 2000) {
  const h = setInterval(() => { tick(app).catch((e) => console.error('tick failed', e)); }, everyMs);
  return () => clearInterval(h);
}
