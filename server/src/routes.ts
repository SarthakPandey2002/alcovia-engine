import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { App } from './app.js';
import { getConfig, saveConfig, windowMinutes } from './config.js';
import { handleRazorpay, sign } from './webhooks.js';
import { StudentInput } from './domain/enrol.js';
import {
  getFormContext, submitParentForm, ParentFormInput, apkLanding, appLogin, studentFromSession,
  onboardingState, answerQuestion,
} from './domain/onboarding.js';
import {
  grantTrial, pauseStudent, resumeStudent, resendStep, updateContact, listStudents, studentDetail, outbox, attention,
  resolveNotification, metrics,
} from './domain/admin.js';
import { createSession } from './domain/monitoring.js';
import { validateTree, nextQuestion, visibleContent } from './questions.js';
import { unknownVars, TEMPLATE_VARS } from './templates.js';
import { advanceBy, advanceTo, advanceToWindowOpen, tick } from './worker.js';
import { isWithinWindow, istDate, formatIst } from './time.js';

const bad = (reply: FastifyReply, code: number, error: unknown) => reply.code(code).send({ error: typeof error === 'string' ? error : error });

export function registerRoutes(f: FastifyInstance, app: App, opts: { adminToken?: string; simulation: boolean; shutdown?: () => void }) {
  // ---------- webhooks ----------
  f.post('/webhooks/razorpay', async (req, reply) => {
    const raw = (req as any).rawBody as string;
    const r = await handleRazorpay(app, raw, req.headers['x-razorpay-signature'] as string | undefined, req.headers['x-razorpay-event-id'] as string | undefined);
    return reply.code(r.status).send(r.body);
  });

  // ---------- parent form (public, token-scoped) ----------
  f.get('/api/public/form/:token', async (req, reply) => {
    const r = await getFormContext(app, (req.params as any).token);
    return r.ok ? r : reply.code(r.reason === 'expired' ? 410 : 404).send({ error: r.reason });
  });
  f.post('/api/public/form/:token', async (req, reply) => {
    const p = ParentFormInput.safeParse(req.body);
    if (!p.success) return bad(reply, 400, p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const r = await submitParentForm(app, (req.params as any).token, p.data);
    return r.ok ? r : reply.code(r.reason === 'expired' ? 410 : 404).send({ error: r.reason });
  });
  f.get('/api/public/apk/:token', async (req, reply) => {
    const r = await apkLanding(app, (req.params as any).token);
    return r.ok ? r : reply.code(r.reason === 'expired' ? 410 : 404).send({ error: r.reason });
  });

  // ---------- student app ----------
  f.post('/api/app/login', async (req, reply) => {
    const t = z.object({ token: z.string() }).safeParse(req.body);
    if (!t.success) return bad(reply, 400, 'token required');
    const r = await appLogin(app, t.data.token);
    return r.ok ? { session: r.session } : reply.code(401).send({ error: r.reason });
  });
  const student = async (req: FastifyRequest, reply: FastifyReply) => {
    const raw = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const s = await studentFromSession(app.db, raw, await app.clock.now());
    if (!s) { reply.code(401).send({ error: 'unauthorized' }); return null; }
    return s;
  };
  f.get('/api/app/onboarding', async (req, reply) => {
    const s = await student(req, reply); if (!s) return;
    return { student: { name: s.name, stage: s.stage }, ...(await onboardingState(app.db, s.id)) };
  });
  f.post('/api/app/onboarding/answer', async (req, reply) => {
    const s = await student(req, reply); if (!s) return;
    const b = z.object({ questionId: z.string(), value: z.any() }).safeParse(req.body);
    if (!b.success) return bad(reply, 400, 'questionId and value required');
    const r = await answerQuestion(app, s.id, b.data.questionId, b.data.value);
    return r.ok ? r.state : reply.code(r.status).send({ error: r.error });
  });
  // What the student sees on their own phone: the messages we sent THEM, their sessions, and today's log status.
  f.get('/api/app/home', async (req, reply) => {
    const s = await student(req, reply); if (!s) return;
    const now = await app.clock.now();
    const [messages, sessions, today] = await Promise.all([
      app.db.query(`select id, template_key, channel, body, subject, coalesce(sent_at, scheduled_for) as at from notifications
                     where student_id=$1 and recipient_role='student' and status in ('sent','delivered') order by sent_at desc nulls last limit 50`, [s.id]),
      app.db.query('select id, mentor_name, starts_at, status from mentor_sessions where student_id=$1 order by starts_at desc limit 20', [s.id]),
      app.db.query('select hours, note from study_logs where student_id=$1 and log_date=$2', [s.id, istDate(now)]),
    ]);
    return { messages: messages.rows, sessions: sessions.rows, today: today.rows[0] ?? null, nowIst: formatIst(now) };
  });
  f.post('/api/app/log', async (req, reply) => {
    const s = await student(req, reply); if (!s) return;
    const b = z.object({ hours: z.number().min(0).max(24), note: z.string().max(300).optional() }).safeParse(req.body);
    if (!b.success) return bad(reply, 400, 'hours (0-24) required');
    const now = await app.clock.now();
    await app.db.query(
      `insert into study_logs(student_id, log_date, hours, note, created_at) values ($1,$2,$3,$4,$5)
       on conflict (student_id, log_date) do update set hours=excluded.hours, note=excluded.note`, [s.id, istDate(now), b.data.hours, b.data.note ?? null, now]);
    return { ok: true, date: istDate(now) };
  });

  // ---------- admin ----------
  f.register(async (a) => {
    a.addHook('onRequest', async (req, reply) => {
      if (opts.adminToken && req.headers['x-admin-token'] !== opts.adminToken) return reply.code(401).send({ error: 'admin token required' });
    });
    const now = () => app.clock.now();

    a.get('/api/admin/students', async () => listStudents(app.db, await now()));
    a.get('/api/admin/students/:id', async (req, reply) => {
      const d = await studentDetail(app.db, (req.params as any).id, await now());
      return d ?? reply.code(404).send({ error: 'not found' });
    });
    a.post('/api/admin/trials', async (req, reply) => {
      const body = req.body as any;
      const p = StudentInput.safeParse(body);
      if (!p.success) return bad(reply, 400, p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
      return grantTrial(app, p.data, body.request_id);
    });
    a.post('/api/admin/students/:id/pause', async (req, reply) => ((await pauseStudent(app, (req.params as any).id)) ? { ok: true } : reply.code(404).send({ error: 'not found' })));
    a.post('/api/admin/students/:id/resume', async (req, reply) => ((await resumeStudent(app, (req.params as any).id)) ? { ok: true } : reply.code(404).send({ error: 'not found' })));
    a.post('/api/admin/students/:id/resend', async (req, reply) => {
      const b = z.object({ step: z.enum(['parent_form', 'app_install']), bypass_quiet_hours: z.boolean().default(false) }).safeParse(req.body);
      if (!b.success) return bad(reply, 400, 'step required');
      const r = await resendStep(app, (req.params as any).id, b.data.step, b.data.bypass_quiet_hours);
      if (r.ok) void tick(app).catch(() => {}); // answer now; sending happens in the background
      return r.ok ? r : reply.code(409).send(r);
    });
    a.patch('/api/admin/students/:id/contact', async (req, reply) => {
      const r = await updateContact(app, (req.params as any).id, req.body as any);
      return r.ok ? r : reply.code(400).send(r);
    });
    a.post('/api/admin/students/:id/sessions', async (req, reply) => {
      const b = z.object({ mentor_name: z.string().min(1), in_minutes: z.number().int().min(0).max(100000) }).safeParse(req.body);
      if (!b.success) return bad(reply, 400, 'mentor_name and in_minutes required');
      const at = new Date((await now()).getTime() + b.data.in_minutes * 60_000);
      return { id: await createSession(app, (req.params as any).id, b.data.mentor_name, at), starts_at: at };
    });
    a.post('/api/admin/sessions/:id/complete', async (req) => {
      await app.db.query(`update mentor_sessions set status='completed' where id=$1 and status='scheduled'`, [(req.params as any).id]);
      return { ok: true };
    });

    a.get('/api/admin/outbox', async (req) => outbox(app.db, req.query as any));
    a.get('/api/admin/attention', async () => attention(app.db, await now()));
    a.post('/api/admin/notifications/:id/resolve', async (req) => { await resolveNotification(app.db, (req.params as any).id, await now()); return { ok: true }; });
    a.get('/api/admin/metrics', async () => metrics(app.db));
    a.get('/api/admin/provider-log', async () => (await app.db.query('select * from provider_log order by sent_at desc limit 200')).rows);

    // config / templates / questions
    a.get('/api/admin/config', async () => getConfig(app.db));
    a.put('/api/admin/config', async (req, reply) => {
      try { return await saveConfig(app.db, req.body); }
      catch (e: any) { return bad(reply, 400, e?.issues ? e.issues.map((i: any) => `${i.path.join('.')}: ${i.message}`).join('; ') : e.message); }
    });
    a.get('/api/admin/templates', async () => ({ vars: TEMPLATE_VARS, templates: (await app.db.query('select * from templates order by key')).rows }));
    a.put('/api/admin/templates/:key', async (req, reply) => {
      const b = z.object({ text: z.string().min(1), email_subject: z.string().min(1), email_body: z.string().min(1) }).safeParse(req.body);
      if (!b.success) return bad(reply, 400, 'text, email_subject, email_body required');
      const unknown = [...unknownVars(b.data.text), ...unknownVars(b.data.email_subject), ...unknownVars(b.data.email_body)];
      if (unknown.length) return bad(reply, 400, `unknown variables: ${[...new Set(unknown)].join(', ')}. Allowed: ${TEMPLATE_VARS.join(', ')}`);
      const r = await app.db.query('update templates set text=$2, email_subject=$3, email_body=$4 where key=$1', [(req.params as any).key, b.data.text, b.data.email_subject, b.data.email_body]);
      return r.rowCount ? { ok: true } : reply.code(404).send({ error: 'unknown template' });
    });
    a.get('/api/admin/question-tree', async () => (await app.db.query('select version, tree, created_at from question_trees order by version desc limit 1')).rows[0]);
    a.put('/api/admin/question-tree', async (req, reply) => {
      const errs = validateTree(req.body);
      if (errs.length) return reply.code(400).send({ error: 'invalid tree', problems: errs });
      const r = await app.db.query<{ version: number }>('insert into question_trees(tree, created_at) values ($1::jsonb,$2) returning version', [JSON.stringify(req.body), await now()]);
      return { ok: true, version: r.rows[0].version, note: 'Students who already logged in keep their version; new logins get this one.' };
    });
    // Live validation + "try it as a student" for the visual editor. Same engine the student app uses.
    a.post('/api/admin/question-tree/validate', async (req) => ({ problems: validateTree(req.body) }));
    a.post('/api/admin/question-tree/preview', async (req, reply) => {
      const b = (req.body ?? {}) as { tree?: any; answers?: Record<string, unknown> };
      const problems = validateTree(b.tree);
      if (problems.length) return reply.code(400).send({ error: 'invalid tree', problems });
      const answers = b.answers ?? {};
      const qn = nextQuestion(b.tree, answers);
      return {
        done: qn === null,
        question: qn ? { id: qn.id, text: qn.text, type: qn.type, options: qn.options ?? [] } : null,
        content: visibleContent(b.tree, answers).map((c) => ({ id: c.id, title: c.title, body: c.body })),
      };
    });
    a.get('/api/admin/cros', async () => (await app.db.query('select * from cros order by name')).rows);

    // time machine
    a.get('/api/admin/clock', async () => {
      const n = await now();
      const [ws, we] = windowMinutes(await getConfig(app.db));
      return { now: n, ist: formatIst(n), offset_ms: await app.clock.offsetMs(), sending_window_open: isWithinWindow(n, ws, we) };
    });
    a.post('/api/admin/clock', async (req, reply) => {
      const b = z.object({ action: z.enum(['advance', 'to_window_open', 'to_ist', 'reset']), minutes: z.number().optional(), ist: z.string().optional() }).safeParse(req.body);
      if (!b.success) return bad(reply, 400, 'bad request');
      if (b.data.action === 'advance') await advanceBy(app, (b.data.minutes ?? 0) * 60_000);
      else if (b.data.action === 'to_window_open') await advanceToWindowOpen(app);
      else if (b.data.action === 'to_ist') {
        const t = new Date(new Date(b.data.ist + 'Z').getTime() - 330 * 60_000);
        if (isNaN(t.getTime()) || t.getTime() < (await now()).getTime()) return bad(reply, 400, 'ist must be a future "YYYY-MM-DDTHH:MM"');
        await advanceTo(app, t);
      } else await app.clock.reset();
      const n = await now();
      return { now: n, ist: formatIst(n) };
    });
    a.post('/api/admin/tick', async () => ({ handled: await tick(app) }));

    // simulators (mock payment gateway). Disabled with ENABLE_SIMULATION=false in a real deployment.
    if (opts.simulation) {
      // Dev convenience: lets a restart close the embedded database cleanly (killing it mid-write can corrupt it).
      if (opts.shutdown) a.post('/api/admin/dev/shutdown', async () => { setTimeout(() => opts.shutdown?.(), 100); return { ok: true }; });
      a.post('/api/admin/simulate/payment', async (req, reply) => {
        const b = z.object({ event_id: z.string().optional(), duplicate: z.boolean().default(false) }).and(StudentInput).safeParse(req.body);
        if (!b.success) return bad(reply, 400, b.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
        const eventId = b.data.event_id || `evt_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const body = JSON.stringify({
          entity: 'event', event: 'payment.captured',
          payload: { payment: { entity: { id: 'pay_' + eventId.slice(4), status: 'captured', notes: {
            student_name: b.data.student_name, student_phone: b.data.student_phone ?? '', student_email: b.data.student_email ?? '',
            parent_name: b.data.parent_name, parent_phone: b.data.parent_phone, parent_email: b.data.parent_email ?? '' } } } },
        });
        const first = await handleRazorpay(app, body, sign(app.webhookSecret, body), eventId);
        const second = b.data.duplicate ? await handleRazorpay(app, body, sign(app.webhookSecret, body), eventId) : null;
        void tick(app).catch(() => {}); // answer now; the worker sends the messages in the background
        return { event_id: eventId, first: first.body, retry_delivery: second?.body ?? null };
      });
    }
  });

  f.get('/health', async () => ({ ok: true }));
}
