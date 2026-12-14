import { describe, it, expect, beforeAll } from 'vitest';
import { makeApp, ist, fmtIst, paymentBody, pay, q, latestLink } from './helpers';
import type { App } from '../src/app';
import { advanceTo, tick } from '../src/worker';
import { submitParentForm, appLogin, answerQuestion, onboardingState, ParentFormInput } from '../src/domain/onboarding';
import { createSession } from '../src/domain/monitoring';
import { pauseStudent } from '../src/domain/admin';

let app: App;
beforeAll(async () => { app = await makeApp(); });

async function onboard(phone: string, name: string, at: string, studentPhone = '9811100000') {
  await app.clock.setNow(ist(at));
  const r: any = (await pay(app, paymentBody({ parent_phone: phone, student_name: name }), 'evt_' + name)).body;
  await tick(app);
  await submitParentForm(app, await latestLink(app, r.studentId, 'form'), ParentFormInput.parse({ relationship: 'father', consent: true, student_phone: studentPhone }));
  const login: any = await appLogin(app, await latestLink(app, r.studentId, 'apk'));
  const pick: Record<string, unknown> = { grade: '9', exam_prep: 'no', business_interest: 'no', health_focus: ['sleep'], mentor_slot: 'evening', goal: 'x' };
  for (let i = 0; i < 20; i++) { const st = await onboardingState(app.db, r.studentId); if (st.done) break; await answerQuestion(app, r.studentId, st.question!.id, pick[st.question!.id]); }
  expect((await q(app, `select stage from student_pipeline where id=$1`, [r.studentId]))[0].stage).toBe('active');
  return { id: r.studentId as string, session: login.session as string };
}
const count = async (id: string, tpl: string) => (await q(app, `select count(*)::int as n from notifications where student_id=$1 and template_key=$2 and channel='whatsapp'`, [id, tpl]))[0].n;

describe('Stage 6: ongoing monitoring', () => {
  it('student with no phone/email is nudged IN-APP (they have logged in), parent follows on the normal delay', async () => {
    const s = await onboard('+919100000005', 'No Phone Nia', '2026-12-14T10:00:00', '');
    await advanceTo(app, ist('2026-12-14T17:30:00'));
    const inApp = await q(app, `select status, to_address from notifications where student_id=$1 and template_key='student_log_nudge'`, [s.id]);
    expect(inApp).toEqual([{ status: 'delivered', to_address: 'in-app' }]);
    expect(await count(s.id, 'parent_log_nudge')).toBe(0);     // parent waits the usual 2h
    await advanceTo(app, ist('2026-12-14T19:30:00'));
    expect(await count(s.id, 'parent_log_nudge')).toBe(1);
    expect(await q(app, `select 1 from events where student_id=$1 and type='student_unreachable'`, [s.id])).toHaveLength(0);
  });

  it('missing daily log -> student nudge at 17:00, parent 2h later, CRO after 3 missed days with context', async () => {
    const s = await onboard('+919100000001', 'Lazy Logger', '2026-12-14T10:00:00');
    await advanceTo(app, ist('2026-12-14T17:30:00'));
    expect(await count(s.id, 'student_log_nudge')).toBe(1);
    expect(await count(s.id, 'parent_log_nudge')).toBe(0);
    await advanceTo(app, ist('2026-12-14T19:30:00'));
    expect(await count(s.id, 'parent_log_nudge')).toBe(1);
    expect(await count(s.id, 'cro_inactivity')).toBe(0);       // only 1 day missed so far
    await advanceTo(app, ist('2026-12-16T17:30:00'));          // day 3
    expect(await count(s.id, 'student_log_nudge')).toBe(3);
    expect(await count(s.id, 'cro_inactivity')).toBe(1);
    const body = (await q(app, `select body from notifications where student_id=$1 and template_key='cro_inactivity' and channel='whatsapp'`, [s.id]))[0].body;
    expect(body).toMatch(/3 consecutive days/);
    expect(body).toMatch(/never logged/);
  });

  it('escalates ONCE, then stops nudging; a new study log re-arms monitoring', async () => {
    const s = await onboard('+919100000006', 'Streak Sid', '2026-12-14T10:00:00');
    await advanceTo(app, ist('2026-12-18T17:30:00'));          // days 14,15,16 missed -> escalation on 16th; 17th & 18th must be silent
    expect(await count(s.id, 'cro_inactivity')).toBe(1);
    expect(await count(s.id, 'student_log_nudge')).toBe(3);
    expect(await count(s.id, 'parent_log_nudge')).toBe(3);
    await app.db.query(`insert into study_logs(student_id, log_date, hours, created_at) values ($1,'2026-12-18',1,$2)`, [s.id, new Date()]);
    await advanceTo(app, ist('2026-12-21T17:30:00'));          // 19,20,21 missed -> a second, separate streak
    expect(await count(s.id, 'cro_inactivity')).toBe(2);
    expect(await count(s.id, 'student_log_nudge')).toBe(6);
  });

  it('a logged day produces no nudge; logging again is idempotent', async () => {
    const s = await onboard('+919100000002', 'Diligent Dev', '2026-12-14T10:00:00');
    for (let i = 0; i < 2; i++) await app.db.query(`insert into study_logs(student_id, log_date, hours, created_at) values ($1,'2026-12-14',2,$2) on conflict (student_id, log_date) do update set hours=excluded.hours`, [s.id, new Date()]);
    await advanceTo(app, ist('2026-12-14T21:00:00'));
    expect(await count(s.id, 'student_log_nudge')).toBe(0);
  });

  it('missed mentor session notifies student, parent and CRO exactly once; completed one does not', async () => {
    const s = await onboard('+919100000003', 'Session Sam', '2026-12-15T09:00:00');
    await app.clock.setNow(ist('2026-12-15T09:30:00'));
    const missed = await createSession(app, s.id, 'Mentor Priya', ist('2026-12-15T11:00:00'));
    const ok = await createSession(app, s.id, 'Mentor Raj', ist('2026-12-15T12:00:00'));
    await app.db.query(`update mentor_sessions set status='completed' where id=$1`, [ok]);
    await advanceTo(app, ist('2026-12-15T13:00:00'));
    const rows = await q(app, `select recipient_role from notifications where student_id=$1 and template_key='session_missed' and channel='whatsapp' order by recipient_role`, [s.id]);
    expect(rows.map((r) => r.recipient_role)).toEqual(['cro', 'parent', 'student']);
    expect((await q(app, `select status from mentor_sessions where id=$1`, [missed]))[0].status).toBe('missed');
  });

  it('paused students are not nudged; monitoring is quiet-hours aware', async () => {
    const s = await onboard('+919100000004', 'Paused Pia', '2026-12-14T10:00:00');
    await pauseStudent(app, s.id);
    await advanceTo(app, ist('2026-12-14T21:00:00'));
    expect(await count(s.id, 'student_log_nudge')).toBe(0);
    const hours = await q<{ h: number }>(app, `select (extract(hour from (sent_at at time zone 'Asia/Kolkata')))::int as h from notifications where sent_at is not null`);
    for (const { h } of hours) { expect(h).toBeGreaterThanOrEqual(8); expect(h).toBeLessThan(20); }
  });
});
void fmtIst;
