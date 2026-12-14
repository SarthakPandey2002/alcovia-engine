import { describe, it, expect } from 'vitest';
import { makeApp, ist, paymentBody, pay, q } from './helpers';
import { openDb } from '../src/db';
import { Clock } from '../src/clock';
import { tickInner } from '../src/worker';
import type { App } from '../src/app';

/**
 * Only meaningful on a real multi-connection Postgres (TEST_NEON=1): two independent workers, each with its own
 * connection pool, race to claim the same due jobs and messages. FOR UPDATE SKIP LOCKED + dedupe keys must make
 * every job run exactly once and every message be sent exactly once.
 */
describe.skipIf(!process.env.TEST_NEON)('two competing workers (real Postgres)', () => {
  it('each job runs once and each message is sent once', async () => {
    const a = await makeApp();
    const b: App = { ...a, db: await openDb({ url: a.db.meta!.url, schema: a.db.meta!.schema }) };
    b.clock = new Clock(b.db);

    await a.clock.setNow(ist('2027-04-01T10:00:00'));
    const N = Number(process.env.RACE_N ?? 6);        // each query crosses the network on Neon, so keep it small
    for (let i = 0; i < N; i++) await pay(a, paymentBody({ parent_phone: `+91941000${String(1001 + i)}`, student_name: `Racer ${i}` }), `evt_race_${i}`);
    await tickInner(a);                                          // send the welcome messages
    await a.clock.setNow(ist('2027-04-01T14:30:00'));            // all N first reminders are now due at once

    // both workers loop at the same moment
    await Promise.all([tickInner(a), tickInner(b), tickInner(a), tickInner(b)]);

    const reminders = await q(a, `select student_id, count(*)::int as n from events where type='reminder_sent' group by student_id`);
    expect(reminders).toHaveLength(N);
    for (const r of reminders) expect(r.n).toBe(1);                // exactly one reminder per student, never two
    const msgs = await q(a, `select count(*)::int as n from notifications where kind='reminder'`);
    expect(msgs[0].n).toBe(N * 4);                                  // parent+cro x whatsapp+email
    // the provider's idempotency key is the notification id: every reminder reached the provider exactly once,
    // and none needed a second attempt (a double claim by both workers would show attempts = 2)
    const joined = await q(a, `select count(*)::int as n, max(n.attempts)::int as max_attempts from notifications n join provider_log p on p.idempotency_key = n.id::text where n.kind='reminder'`);
    expect(joined[0].n).toBe(N * 4);
    expect(joined[0].max_attempts).toBe(1);
    expect((await q(a, `select count(*)::int as n from notifications where status in ('queued','sending')`))[0].n).toBe(0);
    await b.db.close();
  }, 600000);
});
