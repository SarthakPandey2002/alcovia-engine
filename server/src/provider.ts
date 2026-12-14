import crypto from 'node:crypto';
import type { Db } from './db.js';
import type { AutomationConfig } from './config.js';

export class ProviderError extends Error {
  constructor(message: string, public permanent: boolean) { super(message); }
}
export interface SendInput {
  idempotencyKey: string; channel: 'whatsapp' | 'sms' | 'email' | 'app'; to: string; subject: string | null; body: string; attempt: number; now: Date;
}
export interface SendResult { providerId: string; receipt: { status: 'delivered' | 'bounced'; reason?: string } }

/**
 * Mock gateway standing in for Twilio / WhatsApp Business / SES. It behaves like the real thing:
 *  - it honours an idempotency key (a retry after a crash never double-sends),
 *  - it can fail transiently (retry) or permanently (fallback), and
 *  - it reports a delivery receipt separately from acceptance (emails can bounce AFTER being accepted).
 *
 * Test hooks (by recipient address):
 *   phone ending 0000  -> invalid number (permanent, every channel)
 *   phone ending 9999  -> not on WhatsApp (permanent for whatsapp; SMS works -> exercises fallback)
 *   phone ending 5555  -> transient errors on the first 2 attempts, then OK (exercises retry)
 *   email @bounce.test -> accepted, then hard-bounces
 *   email @invalid.test -> rejected immediately (permanent)
 *   config.mock.down_channels -> whole channel is "down" (transient) for outage demos
 */
export async function mockSend(db: Db, cfg: AutomationConfig, m: SendInput): Promise<SendResult> {
  // In-app messages need no external provider: storing the row IS delivery (the app reads it from /api/app/home).
  if (m.channel === 'app') return { providerId: 'app_' + m.idempotencyKey.slice(0, 8), receipt: { status: 'delivered' } };
  if (cfg.mock.down_channels.includes(m.channel as 'whatsapp' | 'sms' | 'email')) throw new ProviderError(`${m.channel} provider unavailable (simulated outage)`, false);
  const digits = m.to.replace(/\D/g, '');
  if (m.channel !== 'email') {
    if (digits.endsWith('0000')) throw new ProviderError('Invalid phone number', true);
    if (m.channel === 'whatsapp' && digits.endsWith('9999')) throw new ProviderError('Number is not registered on WhatsApp', true);
    if (digits.endsWith('5555') && m.attempt <= 2) throw new ProviderError('Gateway timeout (simulated transient error)', false);
  } else {
    if (m.to.endsWith('@invalid.test')) throw new ProviderError('Mailbox address rejected', true);
  }
  // Idempotent in ONE statement: a retried send returns the provider id of the first one instead of sending again.
  const logged = await db.query<{ provider_id: string }>(
    `insert into provider_log(idempotency_key, channel, to_address, subject, body, provider_id, sent_at)
     values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (idempotency_key) do update set idempotency_key = provider_log.idempotency_key
     returning provider_id`,
    [m.idempotencyKey, m.channel, m.to, m.subject, m.body, 'mock_' + crypto.randomBytes(6).toString('hex'), m.now],
  );
  const providerId = logged.rows[0].provider_id;
  const bounced = m.channel === 'email' && m.to.endsWith('@bounce.test');
  return { providerId, receipt: bounced ? { status: 'bounced', reason: 'Hard bounce: mailbox does not exist' } : { status: 'delivered' } };
}
