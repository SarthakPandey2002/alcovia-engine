import type { App } from '../app.js';
import type { Queryable } from '../db.js';
import { getConfig } from '../config.js';
import { addEvent, loadStudent, naturalKey, normPhone } from './util.js';
import { cancelJobs } from './jobs.js';
import { cancelPending, queueMessage, type Step } from '../notify.js';
import { startChain, linkFor, STEPS } from './steps.js';
import { enrol, StudentInput } from './enrol.js';
import { explainJourney, visibleContent, type Tree } from '../questions.js';

export async function grantTrial(app: App, input: StudentInput, requestId?: string) {
  const externalId = requestId?.trim() || 'nk:' + naturalKey(input.parent_phone, input.student_name);
  return enrol(app, { source: 'trial', externalId, ref: externalId, payload: input }, input);
}

export async function pauseStudent(app: App, id: string) {
  const now = await app.clock.now(); // read BEFORE the transaction: a clock query inside it would wait on itself
  return app.db.tx(async (q) => {
    const s = await loadStudent(q, id, true);
    if (!s) return false;
    if (s.paused) return true;
    await q.query('update students set paused=true where id=$1', [id]);
    await addEvent(q, id, 'paused', {}, now);
    await cancelJobs(q, id, 'reminder');
    // Chasing messages go stale, so they are cancelled. Transactional ones (links the parent is waiting for) are HELD, not lost.
    await cancelPending(q, id, 'automation paused', { kinds: ['reminder', 'nudge', 'escalation'] });
    return true;
  });
}

export async function resumeStudent(app: App, id: string) {
  const now = await app.clock.now(); // read BEFORE the transaction: a clock query inside it would wait on itself
  return app.db.tx(async (q) => {
    const s = await loadStudent(q, id, true);
    if (!s) return false;
    if (!s.paused) return true;
    await q.query('update students set paused=false where id=$1', [id]);
    await addEvent(q, id, 'resumed', {}, now);
    const step: Step | null = s.stage === 'awaiting_parent_form' ? 'parent_form' : s.stage === 'awaiting_app_install' ? 'app_install' : null;
    if (step) await startChain(q, id, step, now, await getConfig(q));
    return true;
  });
}

/**
 * Manual resend = an OVERRIDE, not the normal path. It is recorded as kind 'manual' (visible in history),
 * is never auto-cancelled, and by default still respects quiet hours unless the admin explicitly overrides that too.
 */
export async function resendStep(app: App, id: string, step: Step, bypassQuiet: boolean) {
  const now = await app.clock.now(); // read BEFORE the transaction: a clock query inside it would wait on itself
  return app.db.tx(async (q) => {
    const s = await loadStudent(q, id, true);
    if (!s) return { ok: false as const, error: 'student not found' };
    const expected = s.stage === 'awaiting_parent_form' ? 'parent_form' : s.stage === 'awaiting_app_install' ? 'app_install' : null;
    if (expected !== step) return { ok: false as const, error: `student is at stage "${s.stage}", nothing to resend for step "${step}"` };
    const cfg = await getConfig(q);
    const link = await linkFor(q, app, id, step, now, cfg);
    const base = `manual:${id}:${step}:${now.getTime()}`;
    const mk = (role: 'parent' | 'student', templateKey: string) =>
      queueMessage(q, { studentId: id, role, templateKey, kind: 'manual', step, now, cfg, bypassQuiet, dedupeBase: base, vars: { link, reminder_no: 0, max_reminders: cfg.max_reminders } });
    if (step === 'parent_form') await mk('parent', 'parent_onboarding_link');
    else { await mk('parent', 'parent_app_link'); await mk('student', 'student_app_link'); }
    await addEvent(q, id, 'manual_resend', { step, bypassQuiet }, now);
    // If automation had given up (escalated / no pending reminder), restart the chain.
    const pending = await q.query(`select 1 from jobs where student_id=$1 and kind='reminder' and status in ('pending','running') and payload->>'step'=$2`, [id, step]);
    if (!pending.rows.length && !s.paused) await startChain(q, id, step, now, cfg);
    return { ok: true as const };
  });
}

export async function updateContact(app: App, id: string, patch: { parent_phone?: string; parent_email?: string; student_phone?: string | null }) {
  const sets: string[] = []; const vals: unknown[] = [id];
  const add = (col: string, v: unknown) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
  if (patch.parent_phone !== undefined) { const p = normPhone(patch.parent_phone); if (!p) return { ok: false as const, error: 'invalid parent phone' }; add('parent_phone', p); }
  if (patch.student_phone !== undefined) { const p = patch.student_phone ? normPhone(patch.student_phone) : null; if (patch.student_phone && !p) return { ok: false as const, error: 'invalid student phone' }; add('student_phone', p); }
  if (patch.parent_email !== undefined) add('parent_email', patch.parent_email || null);
  if (!sets.length) return { ok: false as const, error: 'nothing to update' };
  const now = await app.clock.now();
  await app.db.tx(async (q) => {
    await q.query(`update students set ${sets.join(', ')} where id=$1`, vals);
    await addEvent(q, id, 'contact_updated', { fields: Object.keys(patch) }, now);
  });
  return { ok: true as const };
}

// ---------- read models for the admin panel ----------

export async function listStudents(q: Queryable, now: Date) {
  const r = await q.query<any>(
    `select p.id, p.name, p.parent_name, p.parent_phone, p.stage, p.stage_since, p.paused, p.trigger_source, p.created_at, c.name as cro_name,
       exists (select 1 from events e where e.student_id=p.id and e.type='escalated' and e.at >= p.stage_since) as escalated,
       (select count(*)::int from notifications n where n.student_id=p.id and n.status in ('failed','bounced') and not n.fell_back and n.resolved_at is null) as failed_sends,
       (select count(*)::int from events e where e.student_id=p.id and e.type='reminder_sent' and e.at >= p.stage_since) as reminders_this_stage,
       exists (select 1 from events e where e.student_id=p.id and e.type='apk_link_opened') as apk_opened
     from student_pipeline p left join cros c on c.id=p.cro_id order by p.stage_since desc`);
  return r.rows.map((s) => ({ ...s, stuck_minutes: Math.max(0, Math.round((now.getTime() - new Date(s.stage_since).getTime()) / 60000)) }));
}

export async function studentDetail(q: Queryable, id: string, now: Date) {
  const s = await loadStudent(q, id);
  if (!s) return null;
  const [events, notifs, jobs, answers, logs, sessions, form, triggers] = await Promise.all([
    q.query('select id, type, data, at from events where student_id=$1 order by at, id', [id]),
    q.query(`select id, group_id, recipient_role, template_key, kind, step, channel, to_address, subject, body, status, attempts, scheduled_for,
               sent_at, delivered_at, error, fell_back, resolved_at, created_at from notifications where student_id=$1 order by created_at, scheduled_for`, [id]),
    q.query(`select id, kind, run_at, status, attempts, payload, last_error from jobs where student_id=$1 order by run_at`, [id]),
    q.query('select question_id, value, answered_at from onboarding_answers where student_id=$1 order by answered_at', [id]),
    q.query('select log_date, hours, note from study_logs where student_id=$1 order by log_date desc', [id]),
    q.query('select id, mentor_name, starts_at, status from mentor_sessions where student_id=$1 order by starts_at', [id]),
    q.query('select answers, submitted_at from parent_forms where student_id=$1', [id]),
    // How this student entered, and every duplicate delivery/click the system absorbed along the way.
    q.query(`select source, external_id, status, deliveries, received_at from inbound_events where student_id=$1 order by received_at`, [id]),
  ]);
  // What the question engine did for this student: every question answered / skipped (and why) / still to come.
  let journey: { version: number; items: ReturnType<typeof explainJourney>; content: string[] } | null = null;
  if (s.question_tree_version) {
    const t = await q.query<{ tree: Tree }>('select tree from question_trees where version=$1', [s.question_tree_version]);
    if (t.rows[0]) {
      const ans = Object.fromEntries(answers.rows.map((r: any) => [r.question_id, r.value]));
      journey = { version: s.question_tree_version, items: explainJourney(t.rows[0].tree, ans), content: visibleContent(t.rows[0].tree, ans).map((c) => c.title) };
    }
  }
  return {
    journey,
    student: { ...s, stuck_minutes: Math.max(0, Math.round((now.getTime() - s.stage_since.getTime()) / 60000)) },
    events: events.rows, notifications: notifs.rows, jobs: jobs.rows, answers: answers.rows, logs: logs.rows, sessions: sessions.rows,
    parentForm: form.rows[0] ?? null,
    entry: { source: s.trigger_source, ref: s.trigger_ref, triggers: triggers.rows },
  };
}

export async function outbox(q: Queryable, filter: { status?: string; studentId?: string }, limit = 300) {
  const r = await q.query(
    `select n.id, n.student_id, s.name as student_name, n.recipient_role, n.template_key, n.kind, n.channel, n.to_address, n.subject, n.body,
            n.status, n.attempts, n.scheduled_for, n.sent_at, n.delivered_at, n.error, n.fell_back, n.created_at
       from notifications n join students s on s.id = n.student_id
      where ($1::text is null or n.status = $1) and ($2::uuid is null or n.student_id = $2)
      order by n.created_at desc, n.scheduled_for desc limit ${Math.min(limit, 1000)}`,
    [filter.status || null, filter.studentId || null]);
  return r.rows;
}

export interface AttentionItem { type: string; severity: 'high' | 'medium'; studentId: string | null; studentName: string | null; detail: string; at: Date; ref?: string }

export async function attention(q: Queryable, now: Date): Promise<AttentionItem[]> {
  const cfg = await getConfig(q);
  const out: AttentionItem[] = [];
  const bad = await q.query<any>(
    `select n.id, n.student_id, s.name, n.status, n.channel, n.recipient_role, n.to_address, n.error, n.created_at
       from notifications n join students s on s.id=n.student_id
      where n.status in ('failed','bounced') and not n.fell_back and n.resolved_at is null order by n.created_at desc`);
  for (const n of bad.rows) out.push({
    type: n.status === 'bounced' ? 'bounced_email' : /phone|number|whatsapp/i.test(n.error ?? '') ? 'invalid_number' : 'failed_send',
    severity: 'high', studentId: n.student_id, studentName: n.name, at: n.created_at, ref: n.id,
    detail: `${n.channel} to ${n.recipient_role} (${n.to_address}) ${n.status}: ${n.error}` });
  const stuck = await q.query<any>(
    `select p.id, p.name, p.stage, p.stage_since, p.paused,
            exists (select 1 from events e where e.student_id=p.id and e.type='escalated' and e.at >= p.stage_since) as escalated
       from student_pipeline p where p.stage <> 'active'`);
  for (const s of stuck.rows) {
    const hrs = (now.getTime() - new Date(s.stage_since).getTime()) / 3600_000;
    // Pausing stops automation; it does NOT make the problem go away, so paused students stay visible.
    const note = s.paused ? ' (automation is paused)' : '';
    if (s.escalated) out.push({ type: 'escalated', severity: 'high', studentId: s.id, studentName: s.name, at: s.stage_since, detail: `Automated reminders exhausted at "${s.stage}". CRO has been told; needs a human call.${note}` });
    else if (hrs >= cfg.stuck_threshold_hours) out.push({ type: 'stuck', severity: 'medium', studentId: s.id, studentName: s.name, at: s.stage_since, detail: `In "${s.stage}" for ${Math.floor(hrs)}h (threshold ${cfg.stuck_threshold_hours}h).${note}` });
  }
  const held = await q.query<any>(
    `select s.id, s.name, count(*)::int as n, min(n.created_at) as at from notifications n join students s on s.id = n.student_id
      where s.paused and n.status = 'queued' and n.kind = 'transactional' group by s.id, s.name`);
  for (const h of held.rows) out.push({ type: 'held_paused', severity: 'high', studentId: h.id, studentName: h.name, at: h.at,
    detail: `${h.n} message(s) the family is waiting for are on hold because automation is paused. Resume to send them.` });
  const inv = await q.query<any>(`select external_id, error, received_at from inbound_events where status='invalid'`);
  for (const e of inv.rows) out.push({ type: 'invalid_webhook', severity: 'high', studentId: null, studentName: null, at: e.received_at, detail: `Webhook ${e.external_id} could not be processed: ${e.error}` });
  const dead = await q.query<any>(`select j.id, j.kind, j.last_error, j.run_at, s.name, j.student_id from jobs j left join students s on s.id=j.student_id where j.status='dead'`);
  for (const j of dead.rows) out.push({ type: 'dead_job', severity: 'high', studentId: j.student_id, studentName: j.name, at: j.run_at, detail: `Job ${j.kind} #${j.id} failed repeatedly: ${j.last_error}` });
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'high' ? -1 : 1));
}

export async function resolveNotification(q: Queryable, id: string, now: Date) {
  await q.query(`update notifications set resolved_at=$2 where id=$1`, [id, now]);
}

export async function metrics(q: Queryable) {
  const stages = await q.query<any>(`select stage, count(*)::int as n from student_pipeline group by stage`);
  const funnel = await q.query<any>(`select
      count(*) filter (where type='student_entered')::int as entered,
      count(*) filter (where type='form_submitted')::int as form_submitted,
      count(*) filter (where type='first_login')::int as first_login,
      count(*) filter (where type='onboarding_completed')::int as onboarding_completed,
      count(*) filter (where type='escalated')::int as escalated from events`);
  const delivery = await q.query<any>(`select channel, status, count(*)::int as n from notifications group by channel, status order by channel`);
  const timing = await q.query<any>(`select
      round(avg(extract(epoch from (fs.at - en.at)) / 3600)::numeric, 1)::float as hours_to_form,
      round(avg(extract(epoch from (fl.at - fs.at)) / 3600)::numeric, 1)::float as hours_form_to_login
    from events en left join events fs on fs.student_id=en.student_id and fs.type='form_submitted'
      left join events fl on fl.student_id=en.student_id and fl.type='first_login' where en.type='student_entered'`);
  return { stages: stages.rows, funnel: funnel.rows[0], delivery: delivery.rows, timing: timing.rows[0] };
}

export { STEPS };
