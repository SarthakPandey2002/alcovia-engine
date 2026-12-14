import type { App } from '../app.js';
import type { Queryable } from '../db.js';
import { getConfig, windowMinutes, type AutomationConfig } from '../config.js';
import { nextAllowedTime, friendlyIst, humanDuration } from '../time.js';
import { enqueueJob, finishJob, cancelJobs, type Job } from './jobs.js';
import { issueToken } from './tokens.js';
import { addEvent, hasEvent, loadStudent } from './util.js';
import { queueMessage, cancelPending, APK_TTL_MS, stepTtlMs, type Step, type Role } from '../notify.js';

/**
 * Stage 3 and Stage 4 are the SAME mechanism with different parameters: a "step" waits for a
 * completion event and nags the people involved until it happens or reminders run out.
 */
export const STEPS: Record<Step, {
  label: string; doneEvent: string; linkPath: string; linkPurpose: 'parent_form' | 'apk';
  reminders: { role: Role; template: string }[];
}> = {
  parent_form: {
    label: 'Parent onboarding form', doneEvent: 'form_submitted', linkPath: 'form', linkPurpose: 'parent_form',
    reminders: [{ role: 'parent', template: 'parent_form_reminder' }, { role: 'cro', template: 'cro_form_reminder' }],
  },
  app_install: {
    label: 'App install & first login', doneEvent: 'first_login', linkPath: 'apk', linkPurpose: 'apk',
    reminders: [
      { role: 'parent', template: 'parent_app_reminder' }, { role: 'student', template: 'student_app_reminder' },
      { role: 'cro', template: 'cro_app_reminder' },
    ],
  },
};

export { APK_TTL_MS, stepTtlMs };

/**
 * First reminder is one interval after the opening message ACTUALLY goes out (which itself may be
 * held until 08:00), then pushed out of quiet hours. Otherwise a 23:00 payment would send the link
 * and a "reminder" in the same minute at 08:00.
 */
export async function startChain(q: Queryable, studentId: string, step: Step, now: Date, cfg: AutomationConfig) {
  // A paused student gets no chain; resume starts a fresh one. (Otherwise resume would leave two chains running.)
  const paused = await q.query<{ paused: boolean }>('select paused from students where id=$1', [studentId]);
  if (paused.rows[0]?.paused) return;
  const c = await q.query<{ n: number }>(
    `select count(*)::int as n from events where student_id=$1 and type='chain_started' and data->>'step'=$2`, [studentId, step]);
  const chain = c.rows[0].n + 1;
  await addEvent(q, studentId, 'chain_started', { step, chain }, now);
  const [ws, we] = windowMinutes(cfg);
  const opening = nextAllowedTime(now, ws, we);
  const runAt = nextAllowedTime(new Date(opening.getTime() + cfg.reminder_interval_minutes * 60_000), ws, we);
  await enqueueJob(q, { kind: 'reminder', studentId, runAt, now, dedupeKey: `reminder:${studentId}:${step}:${chain}:1`, payload: { step, chain, n: 1 } });
}

/** The step finished: stop nagging. Called inside the same transaction that records the completion event. */
export async function completeStep(q: Queryable, studentId: string, step: Step) {
  await cancelJobs(q, studentId, 'reminder', step);
  await cancelPending(q, studentId, 'step already completed', { step });
}

export async function linkFor(q: Queryable, app: App, studentId: string, step: Step, now: Date, cfg: AutomationConfig): Promise<string> {
  const d = STEPS[step];
  const raw = await issueToken(q, studentId, d.linkPurpose, stepTtlMs(step, cfg), now);
  return `${app.baseUrl}/${d.linkPath}/${raw}`;
}

/** Job handler: reminder n of a chain. Runs entirely in one transaction => crash = rollback = safe re-run. */
export async function handleReminder(app: App, q: Queryable, job: Job, now: Date) {
  const { step, chain, n } = job.payload as { step: Step; chain: number; n: number };
  const s = await loadStudent(q, job.student_id!);
  if (!s || s.paused || (await hasEvent(q, s.id, STEPS[step].doneEvent))) return finishJob(q, job.id, now, 'cancelled');
  const cfg = await getConfig(q);
  const d = STEPS[step];

  if (n > cfg.max_reminders) {
    // Reminders exhausted. ESCALATE ONCE to a human (CRO) with context, then stop automated nagging.
    const detail = `Parent: ${s.parent_name} (${s.parent_phone}${s.parent_email ? ', ' + s.parent_email : ''}). ` +
      `${cfg.max_reminders} reminders have gone out since ${friendlyIst(s.stage_since)} (${humanDuration(now.getTime() - s.stage_since.getTime())} ago) with no response.`;
    await addEvent(q, s.id, 'escalated', { step, chain }, now);
    await queueMessage(q, {
      studentId: s.id, role: 'cro', templateKey: 'cro_escalation', kind: 'escalation', step, now, cfg,
      dedupeBase: `esc:${s.id}:${step}:${chain}`,
      vars: { step_label: d.label, max_reminders: cfg.max_reminders, detail },
    });
    return finishJob(q, job.id, now, 'done');
  }

  const link = await linkFor(q, app, s.id, step, now, cfg);
  for (const r of d.reminders) {
    await queueMessage(q, {
      studentId: s.id, student: s, role: r.role, templateKey: r.template, kind: 'reminder', step, now, cfg,
      dedupeBase: `rem:${s.id}:${step}:${chain}:${n}`,
      vars: {
        reminder_no: n, max_reminders: cfg.max_reminders, link,
        // the last automated reminder says so: the parent knows a person is next
        reminder_note: n === cfg.max_reminders ? `This is our last automated reminder, so ${s.cro_name ?? 'our team'} will call you next.` : '',
      },
    });
  }
  await addEvent(q, s.id, 'reminder_sent', { step, chain, n }, now);

  // Next: either the next reminder, or (after the last one) an escalation check after a grace wait.
  const [ws, we] = windowMinutes(cfg);
  const wait = n < cfg.max_reminders ? cfg.reminder_interval_minutes : cfg.escalation_wait_minutes;
  await enqueueJob(q, {
    kind: 'reminder', studentId: s.id, now,
    runAt: nextAllowedTime(new Date(now.getTime() + wait * 60_000), ws, we),
    dedupeKey: `reminder:${s.id}:${step}:${chain}:${n + 1}`, payload: { step, chain, n: n + 1 },
  });
  await finishJob(q, job.id, now, 'done');
}
