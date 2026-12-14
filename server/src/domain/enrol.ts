import { z } from 'zod';
import type { App } from '../app.js';
import { getConfig } from '../config.js';
import { addEvent, naturalKey, normPhone } from './util.js';
import { issueToken } from './tokens.js';
import { queueMessage } from '../notify.js';
import { startChain, stepTtlMs } from './steps.js';

const phone = z.string().transform((s, ctx) => {
  const p = normPhone(s);
  if (!p) { ctx.addIssue({ code: 'custom', message: 'invalid phone number' }); return z.NEVER; }
  return p;
});
const optionalPhone = z.union([z.literal(''), z.null(), phone]).optional().transform((v) => (v ? v : null));
const optionalEmail = z.union([z.literal(''), z.null(), z.string().email()]).optional().transform((v) => (v ? v.toLowerCase() : null));

export const StudentInput = z.object({
  student_name: z.string().trim().min(1).max(100),
  student_phone: optionalPhone,
  student_email: optionalEmail,
  parent_name: z.string().trim().min(1).max(100),
  parent_phone: phone,
  parent_email: optionalEmail,
});
export type StudentInput = z.infer<typeof StudentInput>;

/** reason: same_request = this exact webhook/click was already processed; same_student = a different request for a family+student we already have. */
export type EnrolResult = { duplicate: boolean; studentId: string; reason?: 'same_request' | 'same_student' };

/**
 * STAGE 1 + 2. The single entry point for BOTH triggers (payment webhook and admin trial), so both
 * paths behave identically afterwards. Everything happens in ONE transaction: either the student
 * exists with its events, link, outbox rows and first reminder job - or nothing happened and the
 * trigger can be safely retried.
 *
 * Duplicate protection, in two independent layers:
 *   1. inbound_events PRIMARY KEY (source, external_id)  -> same webhook delivery / same admin request
 *   2. students.natural_key UNIQUE (parent phone + name)  -> different event id for the same real student
 */
export async function enrol(
  app: App,
  trigger: { source: 'payment' | 'trial'; externalId: string; ref: string; payload?: unknown },
  input: StudentInput,
): Promise<EnrolResult> {
  const now = await app.clock.now(); // read BEFORE the transaction: a clock query inside it would wait on itself
  return app.db.tx(async (q) => {
    const inboundSource = trigger.source === 'payment' ? 'razorpay' : 'admin_trial';
    const seen = await q.query<{ inserted: boolean; student_id: string | null }>(
      `insert into inbound_events(source, external_id, status, payload, received_at) values ($1,$2,'processed',$3::jsonb,$4)
       on conflict (source, external_id) do update set deliveries = inbound_events.deliveries + 1
       returning (xmax = 0) as inserted, student_id`,
      [inboundSource, trigger.externalId, JSON.stringify(trigger.payload ?? {}), now],
    );
    if (!seen.rows[0].inserted) return { duplicate: true, reason: 'same_request', studentId: seen.rows[0].student_id ?? '' };

    const nk = naturalKey(input.parent_phone, input.student_name);
    const cro = await q.query<{ id: string }>(
      `select c.id from cros c left join student_pipeline s on s.cro_id = c.id and s.stage <> 'active' group by c.id order by count(s.id), c.name limit 1`);
    const ins = await q.query<{ id: string }>(
      `insert into students(name, student_phone, student_email, parent_name, parent_phone, parent_email, cro_id,
         trigger_source, trigger_ref, natural_key, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (natural_key) do nothing returning id`,
      [input.student_name, input.student_phone, input.student_email, input.parent_name, input.parent_phone, input.parent_email,
       cro.rows[0]?.id ?? null, trigger.source, trigger.ref, nk, now],
    );
    if (!ins.rows[0]) {
      const ex = await q.query<{ id: string }>('select id from students where natural_key=$1', [nk]);
      await q.query(`update inbound_events set status='duplicate', student_id=$3 where source=$1 and external_id=$2`, [inboundSource, trigger.externalId, ex.rows[0].id]);
      return { duplicate: true, reason: 'same_student', studentId: ex.rows[0].id };
    }
    const id = ins.rows[0].id;
    await q.query('update inbound_events set student_id=$3 where source=$1 and external_id=$2', [inboundSource, trigger.externalId, id]);
    await addEvent(q, id, 'student_entered', { source: trigger.source, ref: trigger.ref }, now);

    const cfg = await getConfig(q);
    const raw = await issueToken(q, id, 'parent_form', stepTtlMs('parent_form', cfg), now);
    const link = `${app.baseUrl}/form/${raw}`;
    await addEvent(q, id, 'parent_link_issued', {}, now);
    await queueMessage(q, { studentId: id, role: 'parent', templateKey: 'parent_onboarding_link', kind: 'transactional', step: 'parent_form', now, cfg, dedupeBase: `entry:${id}`, vars: { link } });
    await queueMessage(q, { studentId: id, role: 'cro', templateKey: 'cro_new_student', kind: 'transactional', now, cfg, dedupeBase: `entry:${id}` });
    await startChain(q, id, 'parent_form', now, cfg);
    return { duplicate: false, studentId: id };
  });
}
