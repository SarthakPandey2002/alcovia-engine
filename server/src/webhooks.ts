import crypto from 'node:crypto';
import { z } from 'zod';
import type { App } from './app.js';
import { enrol, StudentInput } from './domain/enrol.js';

export const sign = (secret: string, body: string) => crypto.createHmac('sha256', secret).update(body).digest('hex');

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const PaymentPayload = z.object({
  event: z.string(),
  payload: z.object({
    payment: z.object({
      entity: z.object({
        id: z.string().min(1),
        status: z.string().optional(),
        notes: z.record(z.string(), z.any()).default({}),
      }),
    }),
  }),
});

/**
 * Razorpay webhook. Rules:
 *  - verify the HMAC signature on the RAW body (reject forged calls),
 *  - key idempotency on Razorpay's own event id (x-razorpay-event-id), which is stable across retries,
 *  - answer 2xx for anything we understood (even duplicates) so Razorpay stops retrying,
 *  - record malformed payloads as 'invalid' so they show up in "needs attention" instead of vanishing.
 */
export async function handleRazorpay(app: App, rawBody: string, signature: string | undefined, eventId: string | undefined) {
  if (!signature || !safeEqual(sign(app.webhookSecret, rawBody), signature)) return { status: 401, body: { error: 'bad signature' } };
  if (!eventId) return { status: 400, body: { error: 'missing x-razorpay-event-id' } };
  let json: unknown;
  try { json = JSON.parse(rawBody); } catch { return { status: 400, body: { error: 'invalid json' } }; }

  const parsed = PaymentPayload.safeParse(json);
  const now = await app.clock.now();
  const record = (status: string, error: string | null) => app.db.query(
    `insert into inbound_events(source, external_id, status, error, payload, received_at) values ('razorpay',$1,$2,$3,$4::jsonb,$5)
     on conflict (source, external_id) do update set deliveries = inbound_events.deliveries + 1`,
    [eventId, status, error, rawBody, now]);

  if (!parsed.success) { await record('invalid', 'unparseable payment payload'); return { status: 200, body: { ok: false, recorded: 'invalid' } }; }
  if (parsed.data.event !== 'payment.captured') { await record('ignored', `event ${parsed.data.event} not handled`); return { status: 200, body: { ok: true, ignored: true } }; }

  const p = parsed.data.payload.payment.entity;
  const input = StudentInput.safeParse(p.notes);
  if (!input.success) {
    await record('invalid', 'payment notes missing/invalid student or parent details: ' + input.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('; '));
    return { status: 200, body: { ok: false, recorded: 'invalid' } };
  }
  const r = await enrol(app, { source: 'payment', externalId: eventId, ref: p.id, payload: json }, input.data);
  return { status: 200, body: { ok: true, duplicate: r.duplicate, reason: r.reason, studentId: r.studentId } };
}
