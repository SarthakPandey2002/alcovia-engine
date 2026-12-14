import { z } from 'zod';
import type { App } from '../app.js';
import type { Queryable } from '../db.js';
import { getConfig } from '../config.js';
import { addEvent, loadStudent, normPhone } from './util.js';
import { issueToken, resolveToken } from './tokens.js';
import { queueMessage, reachable } from '../notify.js';
import { startChain, completeStep, APK_TTL_MS } from './steps.js';
import { DEFAULT_TREE, nextQuestion, validateAnswer, visibleContent, summarizeAnswers, type Tree, type Answers } from '../questions.js';
import { enqueueJob } from './jobs.js';
import { istTimeOnDayOf, istDate } from '../time.js';

export const ParentFormInput = z.object({
  relationship: z.enum(['mother', 'father', 'guardian']),
  student_phone: z.string().optional().transform((s) => (s ? normPhone(s) ?? 'INVALID' : null)).refine((v) => v !== 'INVALID', 'invalid student phone'),
  student_email: z.union([z.literal(''), z.string().email()]).optional().transform((v) => v || null),
  preferred_language: z.enum(['english', 'hindi']).default('english'),
  consent: z.literal(true, { error: 'consent is required' }),
  notes: z.string().max(500).optional(),
});

export type FormResult =
  | { ok: true; alreadySubmitted: boolean }
  | { ok: false; reason: 'invalid' | 'expired' | 'revoked' };

/** STAGE 4a: parent submits the form. Idempotent: a double-click or a re-POST changes nothing. */
export async function submitParentForm(app: App, rawToken: string, input: z.infer<typeof ParentFormInput>): Promise<FormResult> {
  const now = await app.clock.now(); // read BEFORE the transaction: a clock query inside it would wait on itself
  return app.db.tx(async (q) => {
    const t = await resolveToken(q, rawToken, 'parent_form', now, true);
    if (!t.ok) return t;
    if (t.usedAt) return { ok: true, alreadySubmitted: true };
    const s = await loadStudent(q, t.studentId, true);
    if (!s) return { ok: false, reason: 'invalid' } as const;

    const first = await addEvent(q, s.id, 'form_submitted', { relationship: input.relationship }, now);
    await q.query(`update link_tokens set used_at=$2 where student_id=$1 and purpose='parent_form' and used_at is null`, [s.id, now]);
    if (!first) return { ok: true, alreadySubmitted: true }; // another link of this student already submitted

    await q.query(`insert into parent_forms(student_id, answers, submitted_at) values ($1,$2::jsonb,$3) on conflict do nothing`, [s.id, JSON.stringify(input), now]);
    if (input.student_phone || input.student_email)
      await q.query(`update students set student_phone = coalesce($2, student_phone), student_email = coalesce($3, student_email) where id=$1`, [s.id, input.student_phone, input.student_email]);

    await completeStep(q, s.id, 'parent_form');
    const cfg = await getConfig(q);
    const apk = await issueToken(q, s.id, 'apk', APK_TTL_MS, now);
    const link = `${app.baseUrl}/apk/${apk}`;
    const base = `appinvite:${s.id}`;
    // If we cannot message the student directly (no number given), ask the parent to pass the link on.
    const fresh = (await loadStudent(q, s.id))!;
    const share_note = reachable(fresh, 'student', cfg) ? '' : `We don't have ${s.name}'s number, so please share this link with them.`;
    await queueMessage(q, { studentId: s.id, role: 'parent', templateKey: 'parent_app_link', kind: 'transactional', step: 'app_install', now, cfg, dedupeBase: base, vars: { link, share_note } });
    await queueMessage(q, { studentId: s.id, role: 'student', templateKey: 'student_app_link', kind: 'transactional', step: 'app_install', now, cfg, dedupeBase: base, vars: { link } });
    await queueMessage(q, { studentId: s.id, role: 'cro', templateKey: 'cro_form_completed', kind: 'transactional', now, cfg, dedupeBase: base });
    await startChain(q, s.id, 'app_install', now, cfg);
    return { ok: true, alreadySubmitted: false };
  });
}

/** Parent-facing read: exposes ONLY what the link's own student needs. */
export async function getFormContext(app: App, rawToken: string) {
  const now = await app.clock.now();
  const t = await resolveToken(app.db, rawToken, 'parent_form', now);
  if (!t.ok) return t;
  const s = await loadStudent(app.db, t.studentId);
  // After submitting, the parent is told the truth about when the app link arrives (it may be held until 8 AM).
  let appLink: { state: 'sent' | 'now' | 'later'; at: Date | null } | null = null;
  if (t.usedAt) {
    const r = await app.db.query<{ sent: boolean; at: Date | null }>(
      `select coalesce(bool_or(status in ('sent','delivered')), false) as sent,
              min(scheduled_for) filter (where status in ('queued','sending')) as at
         from notifications where student_id=$1 and template_key='parent_app_link'`, [s!.id]);
    const { sent, at } = r.rows[0];
    appLink = sent ? { state: 'sent', at: null } : at && new Date(at).getTime() > now.getTime() + 2 * 60_000 ? { state: 'later', at: new Date(at) } : { state: 'now', at: null };
  }
  return { ok: true as const, studentName: s!.name, parentName: s!.parent_name, alreadySubmitted: !!t.usedAt, appLink };
}

export async function apkLanding(app: App, rawToken: string) {
  const now = await app.clock.now();
  const t = await resolveToken(app.db, rawToken, 'apk', now);
  if (!t.ok) return t;
  const s = await loadStudent(app.db, t.studentId);
  await app.db.query(
    `insert into events(student_id, type, data, at)
       select $1,'apk_link_opened','{}'::jsonb,$2 where not exists (select 1 from events where student_id=$1 and type='apk_link_opened')`, [s!.id, now]);
  return { ok: true as const, studentName: s!.name };
}

/**
 * STAGE 4b: how we detect "installed / first login". We cannot observe an install from a server,
 * so the source of truth is the app itself calling us the first time the student logs in.
 * (Softer signal: the personalised APK link being opened -> `apk_link_opened` event.)
 */
export async function appLogin(app: App, apkToken: string): Promise<{ ok: true; session: string } | { ok: false; reason: string }> {
  const now = await app.clock.now(); // read BEFORE the transaction: a clock query inside it would wait on itself
  return app.db.tx(async (q) => {
    const t = await resolveToken(q, apkToken, 'apk', now);
    if (!t.ok) return t;
    const s = await loadStudent(q, t.studentId, true);
    if (!s) return { ok: false as const, reason: 'invalid' };
    const session = await issueToken(q, s.id, 'student_session', APK_TTL_MS, now);
    const first = await addEvent(q, s.id, 'first_login', {}, now);
    if (first) {
      await completeStep(q, s.id, 'app_install');
      const tree = await q.query<{ version: number }>('select max(version) as version from question_trees');
      await q.query('update students set question_tree_version=$2 where id=$1', [s.id, tree.rows[0].version]);
    }
    return { ok: true as const, session };
  });
}

export async function studentFromSession(q: Queryable, rawSession: string, now: Date) {
  const t = await resolveToken(q, rawSession, 'student_session', now);
  if (!t.ok) return null;
  return loadStudent(q, t.studentId);
}

async function loadTree(q: Queryable, version: number | null): Promise<{ tree: Tree; version: number }> {
  const r = await q.query<{ version: number; tree: Tree }>(
    version ? 'select version, tree from question_trees where version=$1' : 'select version, tree from question_trees order by version desc limit 1',
    version ? [version] : [],
  );
  return r.rows[0] ?? { version: 0, tree: DEFAULT_TREE };
}

async function answersOf(q: Queryable, studentId: string): Promise<Answers> {
  const r = await q.query<{ question_id: string; value: unknown }>('select question_id, value from onboarding_answers where student_id=$1', [studentId]);
  return Object.fromEntries(r.rows.map((x) => [x.question_id, x.value]));
}

/** What the app should render now. Questions come ONLY from the decision engine. */
export async function onboardingState(q: Queryable, studentId: string) {
  const s = (await loadStudent(q, studentId))!;
  const { tree } = await loadTree(q, s.question_tree_version);
  const answers = await answersOf(q, studentId);
  const question = nextQuestion(tree, answers);
  return {
    done: question === null,
    question: question ? { id: question.id, text: question.text, type: question.type, options: question.options ?? [] } : null,
    content: visibleContent(tree, answers).map((c) => ({ id: c.id, title: c.title, body: c.body })),
    answered: Object.keys(answers).length,
  };
}

export async function answerQuestion(app: App, studentId: string, questionId: string, value: unknown) {
  const now = await app.clock.now(); // read BEFORE the transaction: a clock query inside it would wait on itself
  return app.db.tx(async (q) => {
    const s = (await loadStudent(q, studentId, true))!;
    if (s.stage === 'awaiting_parent_form' || s.stage === 'awaiting_app_install') return { ok: false as const, status: 409, error: 'complete login first' };
    const { tree, version } = await loadTree(q, s.question_tree_version);
    const answers = await answersOf(q, studentId);
    const expected = nextQuestion(tree, answers);
    if (!expected) return { ok: true as const, state: await onboardingState(q, studentId) };           // already finished: no-op
    if (expected.id !== questionId) return { ok: false as const, status: 409, error: 'that question is not the current one' };
    const bad = validateAnswer(expected, value);
    if (bad) return { ok: false as const, status: 400, error: bad };
    await q.query(`insert into onboarding_answers(student_id, question_id, value, tree_version, answered_at) values ($1,$2,$3::jsonb,$4,$5) on conflict do nothing`,
      [studentId, questionId, JSON.stringify(value), version, now]);
    answers[questionId] = value;
    if (nextQuestion(tree, answers) === null) {
      const first = await addEvent(q, studentId, 'onboarding_completed', {}, now);
      if (first) {
        await scheduleMonitoring(q, studentId, now);
        // Hand the CRO a ready recap, so the first call starts from what the student said. Rule-built, no LLM.
        await queueMessage(q, { studentId, role: 'cro', templateKey: 'cro_onboarding_complete', kind: 'transactional', now, cfg: await getConfig(q),
          dedupeBase: `onbdone:${studentId}`, vars: { summary: summarizeAnswers(tree, answers) } });
      }
    }
    return { ok: true as const, state: await onboardingState(q, studentId) };
  });
}

/** Stage 6 kicks off when onboarding completes. */
export async function scheduleMonitoring(q: Queryable, studentId: string, now: Date) {
  const cfg = await getConfig(q);
  let day = now;
  let at = istTimeOnDayOf(day, cfg.nudges.daily_log_time);
  if (at.getTime() <= now.getTime()) { day = new Date(now.getTime() + 86_400_000); at = istTimeOnDayOf(day, cfg.nudges.daily_log_time); }
  await enqueueJob(q, { kind: 'daily_check', studentId, runAt: at, now, dedupeKey: `daily:${studentId}:${istDate(at)}`, payload: { date: istDate(at) } });
}
