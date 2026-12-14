import crypto from 'node:crypto';
import type { App } from './app.js';
import type { Queryable } from './db.js';
import { getConfig, windowMinutes, type AutomationConfig } from './config.js';
import { nextAllowedTime } from './time.js';
import { render, humanTtl } from './templates.js';
import { loadStudent, hasEvent } from './domain/util.js';
import { mockSend, ProviderError } from './provider.js';

export type Role = 'parent' | 'student' | 'cro';
export type Kind = 'transactional' | 'reminder' | 'nudge' | 'manual' | 'escalation';
export type Step = 'parent_form' | 'app_install';
export const APK_TTL_MS = 30 * 24 * 3600_000;
/** How long the link for a step stays valid. Messages quote it, so it lives here with the message code. */
export const stepTtlMs = (step: Step, cfg: AutomationConfig) => (step === 'app_install' ? APK_TTL_MS : cfg.link_ttl_hours * 3600_000);
const STEP_DONE_EVENT: Record<Step, string> = { parent_form: 'form_submitted', app_install: 'first_login' };

export interface QueueOpts {
  studentId: string; role: Role; templateKey: string; kind: Kind; step?: Step;
  vars?: Record<string, string | number | undefined>;
  /** Stable identity of this logical message. Same key => never queued twice. */
  dedupeBase: string;
  now: Date; cfg: AutomationConfig; bypassQuiet?: boolean;
  /** Already-loaded student (same transaction): saves a query per message. */
  student?: Awaited<ReturnType<typeof loadStudent>>;
}

/**
 * Put a message in the outbox (one row per channel group). Nothing is "sent" here.
 * Quiet hours are applied HERE (scheduled_for) and AGAIN at dispatch time, so no code path can message at night.
 */
export async function queueMessage(q: Queryable, o: QueueOpts): Promise<number> {
  const s = o.student ?? (await loadStudent(q, o.studentId));
  if (!s) throw new Error(`student ${o.studentId} not found`);
  const t = (await q.query<any>('select * from templates where key=$1', [o.templateKey])).rows[0];
  if (!t) throw new Error(`template ${o.templateKey} not found`);
  const contact =
    o.role === 'parent' ? { phone: s.parent_phone, email: s.parent_email }
    : o.role === 'student' ? { phone: s.student_phone, email: s.student_email }
    : { phone: s.cro_phone, email: s.cro_email };
  const policy = o.cfg.delivery[o.role];
  const vars = { student_name: s.name, parent_name: s.parent_name, cro_name: s.cro_name ?? 'team', ...(o.step && o.vars?.link ? { expires_in: humanTtl(stepTtlMs(o.step, o.cfg)) } : {}), ...o.vars };
  const [ws, we] = windowMinutes(o.cfg);
  const when = o.bypassQuiet ? o.now : nextAllowedTime(o.now, ws, we);
  const groupId = crypto.randomUUID();
  let created = 0;

  const insert = async (channel: string, to: string, fallbacks: string[], suffix: string) => {
    const subject = channel === 'email' ? render(t.email_subject, vars) : null;
    // an empty optional variable (e.g. reminder_note) must not leave stray spaces or blank lines
    const body = render(channel === 'email' ? t.email_body : t.text, vars).replace(/\n{3,}/g, '\n\n').trim();
    const r = await q.query(
      `insert into notifications(student_id, group_id, recipient_role, template_key, kind, step, channel, to_address, subject, body,
         fallback_channels, bypass_quiet, scheduled_for, next_attempt_at, dedupe_key, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13,$14,$15) on conflict (dedupe_key) do nothing`,
      [o.studentId, groupId, o.role, o.templateKey, o.kind, o.step ?? null, channel, to, subject, body,
       fallbacks, !!o.bypassQuiet, when, `${o.dedupeBase}|${o.role}|${suffix}`, o.now],
    );
    created += r.rowCount;
  };
  // A student who has logged in is ALWAYS reachable in the app, so in-app is their last-resort channel
  // (and the only one when we hold no phone number for them).
  const inApp = o.role === 'student' && (await hasEvent(q, o.studentId, 'first_login'));
  const phoneChain: string[] = contact.phone ? [...policy.chain] : [];
  if (inApp) phoneChain.push('app');
  if (phoneChain.length) await insert(phoneChain[0], phoneChain[0] === 'app' ? 'in-app' : contact.phone!, phoneChain.slice(1), 'phone');
  if (policy.email && contact.email) await insert('email', contact.email, [], 'email');

  // Someone we are supposed to reach but hold no address for: leave a visible row instead of silently skipping them.
  const skip = async (channel: string, to: string, why: string, suffix: string) => {
    const r = await q.query(
      `insert into notifications(student_id, group_id, recipient_role, template_key, kind, step, channel, to_address, body,
         status, error, scheduled_for, next_attempt_at, dedupe_key, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'cancelled',$10,$11,$11,$12,$13) on conflict (dedupe_key) do nothing`,
      [o.studentId, groupId, o.role, o.templateKey, o.kind, o.step ?? null, channel, to, render(t.text, vars).trim(), why, when, `${o.dedupeBase}|${o.role}|${suffix}`, o.now],
    );
    created += r.rowCount;
  };
  if (o.kind === 'transactional') {
    if (policy.email && !contact.email) await skip('email', '(no email on file)', 'Skipped: no email address on file', 'email-skipped');
    if (policy.chain.length && !contact.phone && !inApp) await skip(policy.chain[0], '(no phone on file)', 'Skipped: no phone number on file', 'phone-skipped');
  }
  return created;
}

/** Can we reach this person at all under the current delivery policy? (e.g. the student's phone is optional) */
export function reachable(s: { parent_phone: string; parent_email: string | null; student_phone: string | null; student_email: string | null; cro_phone: string | null; cro_email: string | null }, role: Role, cfg: AutomationConfig): boolean {
  const c = role === 'parent' ? { p: s.parent_phone, e: s.parent_email } : role === 'student' ? { p: s.student_phone, e: s.student_email } : { p: s.cro_phone, e: s.cro_email };
  const pol = cfg.delivery[role];
  return (pol.chain.length > 0 && !!c.p) || (pol.email && !!c.e);
}

/** Cancel not-yet-sent automated messages that became pointless (step completed, student paused). */
export async function cancelPending(q: Queryable, studentId: string, why: string, opts: { step?: Step; kinds?: Kind[] } = {}) {
  await q.query(
    `update notifications set status='cancelled', error=$2
      where student_id=$1 and status in ('queued') and kind <> 'manual'
        and ($3::text is null or step = $3)
        and ($4::text[] is null or kind = any($4))`,
    [studentId, why, opts.step ?? null, opts.kinds ?? null],
  );
}

const LEASE_MS = 2 * 60_000;

/** Send everything that is due. Returns how many rows it touched. */
export async function dispatchDue(app: App, now: Date): Promise<number> {
  const cfg = await getConfig(app.db);
  const [ws, we] = windowMinutes(cfg);

  // One statement is already atomic: no explicit transaction (saves a BEGIN and a COMMIT round trip).
  const claimed = await (async () => {
    const r = await app.db.query<any>(
      `update notifications set status='sending', attempts = attempts + 1, lease_until = $2
        where id in (
          select id from notifications
           where ((status='queued' and next_attempt_at <= $1) or (status='sending' and lease_until < $1))
             -- Pause HOLDS transactional messages (e.g. the app link a parent is waiting for); they go out on resume.
             and (kind <> 'transactional' or not exists (select 1 from students st where st.id = notifications.student_id and st.paused))
           order by next_attempt_at, created_at limit 25 for update skip locked)
        returning *`,
      [now, new Date(now.getTime() + LEASE_MS)],
    );
    return r.rows;
  })();

  // Each message is independent (its own row, claimed by us), so send several at once: with a remote database
  // the time is spent waiting on round trips, not working. Student / "step done?" lookups are shared per batch.
  const students = new Map<string, ReturnType<typeof loadStudent>>();
  const stepDone = new Map<string, Promise<boolean>>();
  const ctx: Ctx = {
    student: (id) => { if (!students.has(id)) students.set(id, loadStudent(app.db, id)); return students.get(id)!; },
    done: (id, step) => { const k = id + step; if (!stepDone.has(k)) stepDone.set(k, hasEvent(app.db, id, STEP_DONE_EVENT[step])); return stepDone.get(k)!; },
  };
  let next = 0;
  const lane = async () => {
    while (next < claimed.length) {
      const n = claimed[next++];
      try { await processOne(app, cfg, n, now, ws, we, ctx); }
      catch (e) {
        // Unexpected internal error: put it back for retry rather than losing it or hiding it.
        await app.db.query(`update notifications set status='queued', error=$2, next_attempt_at=$3, lease_until=null where id=$1`,
          [n.id, `internal: ${(e as Error).message}`.slice(0, 300), new Date(now.getTime() + 60_000)]);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SEND_CONCURRENCY, claimed.length) }, lane));
  return claimed.length;
}

const SEND_CONCURRENCY = 8;
type Ctx = { student: (id: string) => ReturnType<typeof loadStudent>; done: (id: string, step: Step) => Promise<boolean> };

async function processOne(app: App, cfg: AutomationConfig, n: any, now: Date, ws: number, we: number, ctx: Ctx) {
  const db = app.db;
  const s = await ctx.student(n.student_id);

  // Guards: the world may have changed between queueing and sending.
  if (n.kind !== 'manual') {
    if (s?.paused) return void (await db.query(`update notifications set status='cancelled', error='automation paused', lease_until=null where id=$1`, [n.id]));
    if (n.step && n.kind !== 'escalation' && (await ctx.done(n.student_id, n.step as Step)))
      return void (await db.query(`update notifications set status='cancelled', error='step already completed', lease_until=null where id=$1`, [n.id]));
  }
  // Quiet hours (second enforcement point: also covers retries whose backoff landed at night).
  if (!n.bypass_quiet) {
    const ok = nextAllowedTime(now, ws, we);
    if (ok.getTime() !== now.getTime())
      return void (await db.query(
        `update notifications set status='queued', attempts = attempts - 1, next_attempt_at=$2, lease_until=null where id=$1`, [n.id, ok]));
  }

  try {
    const res = await mockSend(db, cfg, {
      idempotencyKey: n.id, channel: n.channel, to: n.to_address, subject: n.subject, body: n.body, attempt: n.attempts, now,
    });
    // Accepted. The delivery receipt is applied as a separate step, like a real provider webhook.
    if (res.receipt.status === 'delivered') {
      // accepted and already confirmed delivered: one write instead of two
      await db.query(`update notifications set status='delivered', sent_at=$2, delivered_at=$2, provider_id=$3, error=null, lease_until=null where id=$1`, [n.id, now, res.providerId]);
    } else {
      await db.query(`update notifications set status='sent', sent_at=$2, provider_id=$3, error=null, lease_until=null where id=$1`, [n.id, now, res.providerId]);
      await applyReceipt(db, n.id, res.receipt, now);
    }
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    const exhausted = n.attempts >= cfg.retry.max_attempts;
    if (!e.permanent && !exhausted) {
      const wait = cfg.retry.backoff_minutes[Math.min(n.attempts - 1, cfg.retry.backoff_minutes.length - 1)];
      await db.query(`update notifications set status='queued', error=$2, next_attempt_at=$3, lease_until=null where id=$1`,
        [n.id, e.message, new Date(now.getTime() + wait * 60_000)]);
      return;
    }
    await failAndFallback(db, n, `${e.message}${e.permanent ? '' : ` (gave up after ${n.attempts} attempts)`}`, now);
  }
}

export async function applyReceipt(q: Queryable, notificationId: string, r: { status: 'delivered' | 'bounced'; reason?: string }, now: Date) {
  if (r.status === 'delivered') await q.query(`update notifications set status='delivered', delivered_at=$2 where id=$1 and status in ('sent','delivered')`, [notificationId, now]);
  else await q.query(`update notifications set status='bounced', error=$2 where id=$1 and status in ('sent','delivered')`, [notificationId, r.reason ?? 'bounced']);
}

/** Permanent failure: mark failed, and if a fallback channel exists queue it. Never silent. */
async function failAndFallback(db: App['db'], n: any, reason: string, now: Date) {
  await db.tx(async (q) => {
    const next: string | undefined = n.fallback_channels?.[0];
    await q.query(`update notifications set status='failed', error=$2, fell_back=$3, lease_until=null where id=$1`, [n.id, reason, !!next]);
    if (next) {
      await q.query(
        `insert into notifications(student_id, group_id, recipient_role, template_key, kind, step, channel, to_address, subject, body,
           fallback_channels, bypass_quiet, scheduled_for, next_attempt_at, dedupe_key, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,null,$9,$10,$11,$12,$12,$13,$14) on conflict (dedupe_key) do nothing`,
        [n.student_id, n.group_id, n.recipient_role, n.template_key, n.kind, n.step, next, next === 'app' ? 'in-app' : n.to_address,
         // phone channels (WhatsApp/SMS) share one rendered body
         n.body, n.fallback_channels.slice(1), n.bypass_quiet, now, `${n.dedupe_key}|fb:${next}`, now],
      );
    }
  });
}
