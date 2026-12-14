import { describe, it, expect, beforeAll } from 'vitest';
import { makeApp, ist, fmtIst, paymentBody, pay, q, latestLink } from './helpers';
import type { App } from '../src/app';
import { advanceTo, advanceBy, tick } from '../src/worker';
import { submitParentForm, appLogin, answerQuestion, onboardingState, ParentFormInput } from '../src/domain/onboarding';
import { claimJobs } from '../src/domain/jobs';
import { pauseStudent, resumeStudent, grantTrial, attention, studentDetail } from '../src/domain/admin';
import { getConfig, saveConfig } from '../src/config';
import { StudentInput } from '../src/domain/enrol';

let app: App;
beforeAll(async () => { app = await makeApp(); });

const formInput = () => ParentFormInput.parse({ relationship: 'mother', consent: true, student_phone: '9812345678' });

describe('Stage 1: idempotent triggers', () => {
  it('a duplicate webhook delivery starts onboarding exactly once', async () => {
    await app.clock.setNow(ist('2026-12-14T11:00:00'));
    const body = paymentBody({ parent_phone: '+919000000001', student_name: 'Dup Test' });
    const a = await pay(app, body, 'evt_dup_1');
    const b = await pay(app, body, 'evt_dup_1');           // Razorpay retry: same event id
    const c = await pay(app, body.replace('pay_', 'pay_other'), 'evt_dup_2'); // different event id, same real student
    expect(a.status).toBe(200); expect(b.status).toBe(200); expect(c.status).toBe(200);
    expect(b.body).toMatchObject({ duplicate: true });
    expect(c.body).toMatchObject({ duplicate: true });
    expect(await q(app, `select 1 from students where name='Dup Test'`)).toHaveLength(1);
    const sid = (a.body as any).studentId;
    expect(await q(app, `select 1 from events where student_id=$1 and type='student_entered'`, [sid])).toHaveLength(1);
    // parent: whatsapp + email, cro: whatsapp + email  => 4 rows, once
    expect(await q(app, `select 1 from notifications where student_id=$1`, [sid])).toHaveLength(4);
    expect((await q(app, `select deliveries from inbound_events where external_id='evt_dup_1'`))[0].deliveries).toBe(2);
  });

  it('rejects forged webhooks and records malformed payloads instead of dropping them', async () => {
    const body = paymentBody();
    const { handleRazorpay } = await import('../src/webhooks');
    expect((await handleRazorpay(app, body, 'deadbeef', 'evt_forged')).status).toBe(401);
    const noNotes = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_x', notes: {} } } } });
    const { sign } = await import('../src/webhooks');
    const r = await handleRazorpay(app, noNotes, sign(app.webhookSecret, noNotes), 'evt_bad');
    expect(r.body).toMatchObject({ ok: false, recorded: 'invalid' });
    expect((await attention(app.db, await app.clock.now())).some((a) => a.type === 'invalid_webhook')).toBe(true);
  });

  it('admin trial and payment converge on the same flow; double-click is a no-op', async () => {
    const input = StudentInput.parse({ student_name: 'Trial Kid', parent_name: 'P', parent_phone: '9000000002' });
    const r1 = await grantTrial(app, input, 'req-1');
    const r2 = await grantTrial(app, input, 'req-1');
    const r3 = await grantTrial(app, input);               // no request id: natural key still dedupes
    expect(r1.duplicate).toBe(false); expect(r2.duplicate).toBe(true); expect(r3.duplicate).toBe(true);
    expect(await q(app, `select 1 from jobs where student_id=$1 and kind='reminder'`, [r1.studentId])).toHaveLength(1);
    // the UI explains WHY it was ignored, and the student page shows how they entered + how many repeats were absorbed
    expect(r2.reason).toBe('same_request'); expect(r3.reason).toBe('same_student');
    const d = (await studentDetail(app.db, r1.studentId, await app.clock.now()))!;
    expect(d.entry).toMatchObject({ source: 'trial', ref: 'req-1' });
    expect(d.entry.triggers.find((t: any) => t.external_id === 'req-1').deliveries).toBe(2);
  });
});

describe('Stage 3: reminders, quiet hours, escalation', () => {
  it('reminder due at 22:00 IST goes out at 08:00 next morning, then every 4h', async () => {
    await app.clock.setNow(ist('2026-12-14T18:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000000010', student_name: 'Quiet Kid' }), 'evt_quiet')).body;
    await tick(app);
    // initial link sent immediately (18:00 is inside the window)
    const first = await q(app, `select status, sent_at from notifications where student_id=$1 and template_key='parent_onboarding_link' and channel='whatsapp'`, [r.studentId]);
    expect(first[0].status).toBe('delivered');

    await advanceTo(app, ist('2026-12-14T23:30:00'));      // 22:00 reminder was "due" overnight
    expect(await q(app, `select 1 from notifications where student_id=$1 and kind='reminder'`, [r.studentId])).toHaveLength(0);

    await advanceTo(app, ist('2026-12-15T08:00:30'));
    const rem1 = await q(app, `select recipient_role, sent_at, channel from notifications where student_id=$1 and kind='reminder' order by sent_at`, [r.studentId]);
    expect(rem1.length).toBe(4);                            // parent(whatsapp+email) + cro(whatsapp+email)
    for (const n of rem1) expect(fmtIst(n.sent_at)).toBe('2026-12-15 08:00');

    await advanceTo(app, ist('2026-12-15T12:00:30'));       // next reminder 4h after the real send
    const times = (await q(app, `select distinct sent_at from notifications where student_id=$1 and kind='reminder' order by sent_at`, [r.studentId])).map((x) => fmtIst(x.sent_at));
    expect(times).toEqual(['2026-12-15 08:00', '2026-12-15 12:00']);
  });

  it('payment at 23:00: link goes at 08:00 and the FIRST reminder 4h later (not the same minute)', async () => {
    await app.clock.setNow(ist('2026-12-17T23:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000000013', student_name: 'Night Payer' }), 'evt_night')).body;
    await advanceTo(app, ist('2026-12-18T08:00:30'));
    expect(fmtIst((await q(app, `select sent_at from notifications where student_id=$1 and template_key='parent_onboarding_link' and channel='whatsapp'`, [r.studentId]))[0].sent_at)).toBe('2026-12-18 08:00');
    expect(await q(app, `select 1 from notifications where student_id=$1 and kind='reminder'`, [r.studentId])).toHaveLength(0);
    await advanceTo(app, ist('2026-12-18T12:00:30'));
    expect(fmtIst((await q(app, `select sent_at from notifications where student_id=$1 and kind='reminder' and channel='whatsapp' and recipient_role='parent'`, [r.studentId]))[0].sent_at)).toBe('2026-12-18 12:00');
  });

  it('NEVER sends outside 08:00-20:00 IST across a multi-day fast-forward', async () => {
    const hours = await q<{ h: number }>(app, `select (extract(hour from (sent_at at time zone 'Asia/Kolkata')))::int as h from notifications where sent_at is not null`);
    expect(hours.length).toBeGreaterThan(5);
    for (const { h } of hours) { expect(h).toBeGreaterThanOrEqual(8); expect(h).toBeLessThan(20); }
  });

  it('after max reminders it escalates once to the CRO and stops', async () => {
    await app.clock.setNow(ist('2026-12-16T09:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000000011', student_name: 'Silent Family' }), 'evt_silent')).body;
    await advanceBy(app, 6 * 24 * 3600_000);
    const sent = await q(app, `select count(*)::int as n from notifications where student_id=$1 and template_key='parent_form_reminder' and channel='whatsapp'`, [r.studentId]);
    expect(sent[0].n).toBe(4);                              // exactly max_reminders (default 4), never a 5th
    const reminders = await q(app, `select data->>'n' as n from events where student_id=$1 and type='reminder_sent' order by id`, [r.studentId]);
    expect(reminders.map((x) => x.n)).toEqual(['1', '2', '3', '4']);
    const esc = await q(app, `select 1 from notifications where student_id=$1 and template_key='cro_escalation'`, [r.studentId]);
    expect(esc.length).toBe(2);                             // whatsapp + email, ONE escalation
    expect(await q(app, `select 1 from jobs where student_id=$1 and status in ('pending','running')`, [r.studentId])).toHaveLength(0);
    const att = await attention(app.db, await app.clock.now());
    expect(att.some((a) => a.type === 'escalated' && a.studentId === r.studentId)).toBe(true);
  });

  it('config is respected: interval / max reminders come from settings, not code', async () => {
    await saveConfig(app.db, { reminder_interval_minutes: 60, max_reminders: 2 });
    await app.clock.setNow(ist('2026-12-20T10:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000000012', student_name: 'Cfg Kid' }), 'evt_cfg')).body;
    await advanceBy(app, 3 * 24 * 3600_000);
    const n = await q(app, `select data->>'n' as n from events where student_id=$1 and type='reminder_sent'`, [r.studentId]);
    expect(n).toHaveLength(2);
    await saveConfig(app.db, { reminder_interval_minutes: 240, max_reminders: 6 });
  });
});

describe('Stage 4 + 5: form -> app -> adaptive onboarding', () => {
  it('end to end: payment -> form -> install/login -> questions -> active', async () => {
    await app.clock.setNow(ist('2026-12-21T10:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000000020', student_name: 'Happy Path' }), 'evt_happy')).body;
    const sid = r.studentId;
    await tick(app);
    expect((await q(app, `select stage from student_pipeline where id=$1`, [sid]))[0].stage).toBe('awaiting_parent_form');

    const formTok = await latestLink(app, sid, 'form');
    const s1 = await submitParentForm(app, formTok, formInput());
    const s2 = await submitParentForm(app, formTok, formInput());       // double submit
    expect(s1).toMatchObject({ ok: true, alreadySubmitted: false });
    expect(s2).toMatchObject({ ok: true, alreadySubmitted: true });
    expect((await q(app, `select stage from student_pipeline where id=$1`, [sid]))[0].stage).toBe('awaiting_app_install');
    await tick(app);

    // app link to parent AND student (student number given in the form), once each
    const links = await q(app, `select recipient_role from notifications where student_id=$1 and template_key in ('parent_app_link','student_app_link') and channel='whatsapp'`, [sid]);
    expect(links.map((l) => l.recipient_role).sort()).toEqual(['parent', 'student']);
    // pending parent-form reminders are gone
    expect(await q(app, `select 1 from jobs where student_id=$1 and payload->>'step'='parent_form' and status in ('pending','running')`, [sid])).toHaveLength(0);

    // Stage 4 reminders keep going until first login
    await advanceBy(app, 5 * 3600_000);
    expect((await q(app, `select count(*)::int as n from events where student_id=$1 and type='reminder_sent' and data->>'step'='app_install'`, [sid]))[0].n).toBeGreaterThanOrEqual(1);

    const apkTok = await latestLink(app, sid, 'apk');
    const login = await appLogin(app, apkTok) as any;
    expect(login.ok).toBe(true);
    expect((await appLogin(app, apkTok) as any).ok).toBe(true);        // idempotent: still one first_login
    expect(await q(app, `select 1 from events where student_id=$1 and type='first_login'`, [sid])).toHaveLength(1);
    expect((await q(app, `select stage from student_pipeline where id=$1`, [sid]))[0].stage).toBe('onboarding');
    const before = (await q(app, `select count(*)::int as n from notifications where student_id=$1`, [sid]))[0].n;
    await advanceBy(app, 2 * 24 * 3600_000);                            // reminders must have stopped
    expect((await q(app, `select count(*)::int as n from notifications where student_id=$1 and kind='reminder' and created_at > $2`, [sid, ist('2026-12-21T16:00:00')]))[0].n).toBe(0);
    void before;

    // Stage 5: adaptive questions. Say "no exam prep" -> never see exam questions.
    const ans: Record<string, unknown> = { grade: '10', exam_prep: 'no', business_interest: 'no', health_focus: ['sleep'], mentor_slot: 'evening', goal: 'learn' };
    const asked: string[] = [];
    for (let i = 0; i < 20; i++) {
      const st = await onboardingState(app.db, sid);
      if (st.done) break;
      asked.push(st.question!.id);
      const res: any = await answerQuestion(app, sid, st.question!.id, ans[st.question!.id]);
      expect(res.ok).toBe(true);
    }
    expect(asked).toEqual(['grade', 'exam_prep', 'business_interest', 'health_focus', 'mentor_slot', 'goal']);
    expect((await q(app, `select stage from student_pipeline where id=$1`, [sid]))[0].stage).toBe('active');
    const wrong: any = await answerQuestion(app, sid, 'exam_which', 'jee');   // answering a question that was never asked
    expect(wrong.ok === false || wrong.state?.done).toBe(true);
  });

  it('expired / forged links are refused and expose nothing', async () => {
    const bogus = await submitParentForm(app, 'x'.repeat(43), formInput());
    expect(bogus).toMatchObject({ ok: false, reason: 'invalid' });
    await app.clock.setNow(ist('2026-12-25T10:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000000021', student_name: 'Late Parent' }), 'evt_late')).body;
    await tick(app);
    const tok = await latestLink(app, r.studentId, 'form');
    await app.clock.setNow(ist('2026-12-30T10:00:00'));               // > 72h later
    expect(await submitParentForm(app, tok, formInput())).toMatchObject({ ok: false, reason: 'expired' });
  });
});

describe('Non-negotiables: nothing fails silently, restart-safe', () => {
  it('WhatsApp rejects the number -> falls back to SMS; shows in history', async () => {
    await app.clock.setNow(ist('2027-01-04T10:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000009999', student_name: 'Fallback Kid' }), 'evt_fb')).body;
    await tick(app);
    const rows = await q(app, `select channel, status, fell_back from notifications where student_id=$1 and recipient_role='parent' and template_key='parent_onboarding_link' and channel in ('whatsapp','sms') order by created_at, channel desc`, [r.studentId]);
    expect(rows.find((x) => x.channel === 'whatsapp')).toMatchObject({ status: 'failed', fell_back: true });
    expect(rows.find((x) => x.channel === 'sms')).toMatchObject({ status: 'delivered' });
    expect((await attention(app.db, await app.clock.now())).some((a) => a.studentId === r.studentId && a.type !== 'stuck')).toBe(false);
  });

  it('transient provider errors are retried with backoff and then succeed', async () => {
    await app.clock.setNow(ist('2027-01-05T10:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000005555', student_name: 'Retry Kid' }), 'evt_retry')).body;
    await advanceBy(app, 30 * 60_000);
    const row = (await q(app, `select status, attempts from notifications where student_id=$1 and recipient_role='parent' and channel='whatsapp'`, [r.studentId]))[0];
    expect(row).toMatchObject({ status: 'delivered', attempts: 3 });
  });

  it('invalid number on every channel -> failed and surfaced in needs-attention', async () => {
    await app.clock.setNow(ist('2027-01-06T10:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000000000', student_name: 'Bad Number' }), 'evt_bad_no')).body;
    await tick(app);
    const att = await attention(app.db, await app.clock.now());
    expect(att.some((a) => a.studentId === r.studentId && a.type === 'invalid_number')).toBe(true);
  });

  it('hard-bounced email shows up as bounced_email', async () => {
    await app.clock.setNow(ist('2027-01-07T10:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000000030', parent_email: 'x@bounce.test', student_name: 'Bounce Kid' }), 'evt_bounce')).body;
    await tick(app);
    expect((await attention(app.db, await app.clock.now())).some((a) => a.studentId === r.studentId && a.type === 'bounced_email')).toBe(true);
  });

  it('provider outage: messages wait and are retried, none lost, none duplicated', async () => {
    await app.clock.setNow(ist('2027-01-08T10:00:00'));
    await saveConfig(app.db, { mock: { down_channels: ['whatsapp'] }, retry: { max_attempts: 6, backoff_minutes: [5] } });
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000000031', student_name: 'Outage Kid' }), 'evt_outage')).body;
    await advanceBy(app, 20 * 60_000);
    expect((await q(app, `select status from notifications where student_id=$1 and recipient_role='parent' and channel='whatsapp'`, [r.studentId]))[0].status).toBe('queued');
    await saveConfig(app.db, { mock: { down_channels: [] } });         // provider recovers
    await advanceBy(app, 20 * 60_000);
    expect((await q(app, `select status from notifications where student_id=$1 and recipient_role='parent' and channel='whatsapp'`, [r.studentId]))[0].status).toBe('delivered');
    expect(await q(app, `select 1 from provider_log where to_address='+919000000031' and body like '%onboarding form%'`)).toHaveLength(1);
    await saveConfig(app.db, { retry: { max_attempts: 3, backoff_minutes: [1, 5, 15] } });
  });

  it('crash mid-job: the job is re-run after its lease expires and produces effects exactly once', async () => {
    await app.clock.setNow(ist('2027-01-11T10:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000000040', student_name: 'Crash Kid' }), 'evt_crash')).body;
    await tick(app);
    await app.clock.setNow(ist('2027-01-11T14:00:30'));               // first reminder is due
    const claimed = await claimJobs(app.db, await app.clock.now());     // a worker claims it ...
    expect(claimed.length).toBeGreaterThan(0);                          // ... and "crashes" before finishing
    await advanceTo(app, ist('2027-01-11T14:10:00'));                   // lease (2 min) expired, restart picks it up
    const sent = await q(app, `select data->>'n' as n from events where student_id=$1 and type='reminder_sent'`, [r.studentId]);
    expect(sent.map((x) => x.n)).toEqual(['1']);
    expect(await q(app, `select 1 from notifications where student_id=$1 and kind='reminder' and recipient_role='parent' and channel='whatsapp'`, [r.studentId])).toHaveLength(1);
    expect(await q(app, `select 1 from provider_log where to_address='+919000000040' and body like 'Reminder 1/%'`)).toHaveLength(1);
  });

  it('pause stops automation, resume restarts it; stage always derived from events', async () => {
    await app.clock.setNow(ist('2027-01-12T10:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000000050', student_name: 'Pause Kid' }), 'evt_pause')).body;
    await tick(app);
    await pauseStudent(app, r.studentId);
    await advanceBy(app, 2 * 24 * 3600_000);
    expect(await q(app, `select 1 from notifications where student_id=$1 and kind='reminder'`, [r.studentId])).toHaveLength(0);
    await resumeStudent(app, r.studentId);
    await advanceBy(app, 5 * 3600_000);
    expect((await q(app, `select 1 from notifications where student_id=$1 and kind='reminder'`, [r.studentId])).length).toBeGreaterThan(0);
  });
});

describe('Pause semantics (regression: paused students must not be hidden or lose messages)', () => {
  it('an escalated student stays in needs-attention after being paused', async () => {
    await app.clock.setNow(ist('2027-02-01T10:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000000060', student_name: 'Escalated Then Paused' }), 'evt_ep')).body;
    await advanceBy(app, 4 * 24 * 3600_000);
    const find = async () => (await attention(app.db, await app.clock.now())).find((a) => a.studentId === r.studentId && a.type === 'escalated');
    expect(await find()).toBeTruthy();
    await pauseStudent(app, r.studentId);
    expect((await find())?.detail).toMatch(/paused/);
  });

  it('form submitted while paused: app links are HELD (not cancelled), no stray reminders, sent on resume, one chain only', async () => {
    await app.clock.setNow(ist('2027-02-02T10:00:00'));
    const r: any = (await pay(app, paymentBody({ parent_phone: '+919000000061', student_name: 'Paused Submitter' }), 'evt_ps')).body;
    await tick(app);
    const tok = await latestLink(app, r.studentId, 'form');
    await pauseStudent(app, r.studentId);
    await submitParentForm(app, tok, formInput());
    await advanceBy(app, 6 * 3600_000);
    const links = () => q(app, `select status from notifications where student_id=$1 and template_key='parent_app_link' and channel='whatsapp'`, [r.studentId]);
    expect((await links())[0].status).toBe('queued');                                   // held, not lost
    expect((await attention(app.db, await app.clock.now())).some((a) => a.type === 'held_paused' && a.studentId === r.studentId)).toBe(true);
    expect(await q(app, `select 1 from notifications where student_id=$1 and kind='reminder' and step='app_install'`, [r.studentId])).toHaveLength(0);
    await resumeStudent(app, r.studentId);
    await tick(app);
    expect((await links())[0].status).toBe('delivered');                                // released on resume
    await advanceBy(app, 18 * 3600_000);                                                // 16:00 resume -> reminder due 20:00 -> held to 08:00 next day
    expect((await q(app, `select count(*)::int as n from events where student_id=$1 and type='chain_started' and data->>'step'='app_install'`, [r.studentId]))[0].n).toBe(1);
    expect((await q(app, `select count(*)::int as n from events where student_id=$1 and type='reminder_sent' and data->>'step'='app_install' and data->>'n'='1'`, [r.studentId]))[0].n).toBe(1);
  });
});
