import { describe, it, expect, beforeAll } from 'vitest';
import Fastify from 'fastify';
import { makeApp, ist, paymentBody, pay, q, latestLink } from './helpers';
import type { App } from '../src/app';
import { registerRoutes } from '../src/routes';
import { tick, advanceTo } from '../src/worker';
import { submitParentForm, appLogin, answerQuestion, onboardingState, ParentFormInput } from '../src/domain/onboarding';

let app: App;
let f: ReturnType<typeof Fastify>;
beforeAll(async () => {
  app = await makeApp();
  f = Fastify();
  f.addContentTypeParser('application/json', { parseAs: 'string' }, (req: any, body: any, done: any) => { (req as any).rawBody = body; done(null, body ? JSON.parse(body as string) : {}); });
  registerRoutes(f, app, { simulation: false });
  await f.ready();
});

async function activeStudent(phone: string, name: string, studentPhone = '98' + phone.slice(-8)) {
  const r: any = (await pay(app, paymentBody({ parent_phone: phone, student_name: name }), 'evt_' + name)).body;
  await tick(app);
  await submitParentForm(app, await latestLink(app, r.studentId, 'form'), ParentFormInput.parse({ relationship: 'mother', consent: true, student_phone: studentPhone }));
  const login: any = await appLogin(app, await latestLink(app, r.studentId, 'apk'));
  const pick: Record<string, unknown> = { grade: '9', exam_prep: 'no', business_interest: 'no', health_focus: ['sleep'], mentor_slot: 'evening', goal: 'x' };
  for (let i = 0; i < 20; i++) { const st = await onboardingState(app.db, r.studentId); if (st.done) break; await answerQuestion(app, r.studentId, st.question!.id, pick[st.question!.id]); }
  return { id: r.studentId as string, session: login.session as string };
}
const home = async (session?: string) => f.inject({ method: 'GET', url: '/api/app/home', headers: session ? { authorization: 'Bearer ' + session } : {} });

describe('student app: own messages only', () => {
  it('shows the student their own nudges and never another student\'s; refuses without a valid session', async () => {
    await app.clock.setNow(ist('2027-03-01T10:00:00'));
    const a = await activeStudent('+919300000001', 'Alpha Student');
    const b = await activeStudent('+919300000002', 'Beta Student');
    await advanceTo(app, ist('2027-03-01T17:30:00'));          // both get the 17:00 log nudge
    const ha = (await home(a.session)).json();
    const hb = (await home(b.session)).json();
    expect(ha.messages.length).toBeGreaterThan(0);
    expect(ha.messages.every((m: any) => m.body.includes('Alpha Student'))).toBe(true);
    expect(hb.messages.every((m: any) => m.body.includes('Beta Student'))).toBe(true);
    // parent / CRO messages about the same student are NOT shown in the student's app
    const parentTexts = await q(app, `select body from notifications where student_id=$1 and recipient_role in ('parent','cro')`, [a.id]);
    for (const p of parentTexts) expect(ha.messages.some((m: any) => m.body === p.body)).toBe(false);
    expect((await home()).statusCode).toBe(401);
    expect((await home('x'.repeat(43))).statusCode).toBe(401);
  });

  it('a student with NO phone still receives their nudges in the app', async () => {
    await app.clock.setNow(ist('2027-03-05T10:00:00'));
    const c = await activeStudent('+919300000003', 'Gamma Student', '');
    await advanceTo(app, ist('2027-03-05T17:30:00'));
    const h = (await home(c.session)).json();
    expect(h.messages.length).toBe(1);
    expect(h.messages[0]).toMatchObject({ channel: 'app' });
    expect(h.messages[0].body).toContain('Gamma Student');
  });
});
