import type { App } from '../app.js';
import type { Queryable } from '../db.js';
import { getConfig, windowMinutes } from '../config.js';
import { istDate, istTimeOnDayOf, nextAllowedTime, friendlyIst } from '../time.js';
import { enqueueJob, finishJob, type Job } from './jobs.js';
import { loadStudent, hasEvent } from './util.js';
import { queueMessage, reachable } from '../notify.js';
import { addEvent } from './util.js';

/**
 * STAGE 6 (working slice): after onboarding the system keeps watching, and acts on its own.
 *   daily_check      -> no study log today? nudge the student; parent later; CRO after N missed days (with context)
 *   parent_nudge     -> still no log N minutes after the student nudge? nudge the parent
 *   session_check    -> mentor session still "scheduled" after it should have happened? tell student, parent, CRO
 * Same quiet hours and the same config as everything else, because everything goes through the same outbox.
 */
export async function handleDailyCheck(app: App, q: Queryable, job: Job, now: Date) {
  const date: string = job.payload.date;
  const s = await loadStudent(q, job.student_id!);
  const cfg = await getConfig(q);

  if (s && !s.paused && s.stage === 'active') {
    const logged = await q.query('select 1 from study_logs where student_id=$1 and log_date=$2', [s.id, date]);
    if (!logged.rows.length) {
      const done = (await q.query<{ at: Date }>(`select at from events where student_id=$1 and type='onboarding_completed'`, [s.id])).rows[0]?.at;
      const doneDate = done ? istDate(done) : date;
      const lastLog = (await q.query<{ log_date: string; hours: number }>('select log_date, hours from study_logs where student_id=$1 order by log_date desc limit 1', [s.id])).rows[0];
      const lastActive = lastLog && lastLog.log_date > doneDate ? lastLog.log_date : doneDate;

      // Escalate ONCE per inactivity streak, then stop automated nudging: a human (the CRO) now owns it.
      // A new study log ends the streak and re-arms everything.
      const handedOver = (await q.query(`select 1 from events where student_id=$1 and type='inactivity_escalated' and data->>'date' > $2 limit 1`, [s.id, lastActive])).rows.length > 0;
      if (!handedOver) {
        // The student's phone is optional. If we cannot reach them, say so (visible in the timeline) and
        // go straight to the parent instead of silently doing nothing.
        const canReachStudent = reachable(s, 'student', cfg) || (await hasEvent(q, s.id, 'first_login')); // logged in => reachable in-app
        if (canReachStudent) await queueMessage(q, { studentId: s.id, role: 'student', templateKey: 'student_log_nudge', kind: 'nudge', now, cfg, dedupeBase: `lognudge:${s.id}:${date}` });
        else await addEvent(q, s.id, 'student_unreachable', { for: 'daily_log_nudge', date }, now);
        await enqueueJob(q, {
          kind: 'parent_nudge', studentId: s.id, now, payload: { date },
          runAt: new Date(now.getTime() + (canReachStudent ? cfg.nudges.parent_nudge_delay_minutes : 0) * 60_000), dedupeKey: `parentnudge:${s.id}:${date}`,
        });
        // Consecutive missed days (counting from onboarding completion).
        let missed = 0;
        for (let i = 0; i < cfg.nudges.inactivity_days; i++) {
          const d = istDate(new Date(new Date(`${date}T12:00:00+05:30`).getTime() - i * 86_400_000));
          if (d < doneDate) break;
          const has = await q.query('select 1 from study_logs where student_id=$1 and log_date=$2', [s.id, d]);
          if (has.rows.length) break;
          missed++;
        }
        if (missed >= cfg.nudges.inactivity_days) {
          const goal = await studentGoal(q, s.id, s.question_tree_version);
          const login = (await q.query<{ at: Date }>(`select at from events where student_id=$1 and type='first_login'`, [s.id])).rows[0]?.at;
          const detail = `No study log for ${missed} consecutive days (through ${date}). ` +
            (lastLog ? `Last log: ${lastLog.log_date} (${lastLog.hours}h). ` : 'They have never logged any study work. ') +
            `First app login: ${login ? istDate(login) : 'never'}. ` + (goal ? `${goal} ` : '') +
            `Student and parent were nudged each day; automated nudges now stop until they log again.`;
          await queueMessage(q, { studentId: s.id, role: 'cro', templateKey: 'cro_inactivity', kind: 'escalation', now, cfg, dedupeBase: `inactive:${s.id}:${date}`, vars: { detail } });
          await addEvent(q, s.id, 'inactivity_escalated', { date, missed }, now);
        }
      }
    }
  }
  // Recurring: always book tomorrow's check (deterministic key => never doubled).
  const nextDay = new Date(istTimeOnDayOf(new Date(`${date}T12:00:00+05:30`), cfg.nudges.daily_log_time).getTime() + 86_400_000);
  await enqueueJob(q, { kind: 'daily_check', studentId: job.student_id, runAt: nextDay, now, dedupeKey: `daily:${job.student_id}:${istDate(nextDay)}`, payload: { date: istDate(nextDay) } });
  await finishJob(q, job.id, now, 'done');
}

/**
 * What the student themselves told us in onboarding (their last free-text answer), so the CRO can open the call
 * with something personal. Reads the tree version the student was pinned to; empty if there is none.
 */
async function studentGoal(q: Queryable, studentId: string, version: number | null): Promise<string> {
  if (!version) return '';
  const [t, a] = await Promise.all([
    q.query<{ tree: { questions: { id: string; text: string; type: string }[] } }>('select tree from question_trees where version=$1', [version]),
    q.query<{ question_id: string; value: unknown }>('select question_id, value from onboarding_answers where student_id=$1', [studentId]),
  ]);
  const answered = new Map(a.rows.map((r) => [r.question_id, r.value]));
  const last = [...(t.rows[0]?.tree.questions ?? [])].reverse().find((x) => x.type === 'text' && typeof answered.get(x.id) === 'string');
  return last ? `In onboarding, asked "${last.text}", they wrote: "${String(answered.get(last.id)).slice(0, 200)}".` : '';
}

export async function handleParentNudge(app: App, q: Queryable, job: Job, now: Date) {
  const date: string = job.payload.date;
  const s = await loadStudent(q, job.student_id!);
  if (s && !s.paused) {
    const logged = await q.query('select 1 from study_logs where student_id=$1 and log_date=$2', [s.id, date]);
    if (!logged.rows.length) {
      const cfg = await getConfig(q);
      await queueMessage(q, { studentId: s.id, role: 'parent', templateKey: 'parent_log_nudge', kind: 'nudge', now, cfg, dedupeBase: `lognudge:${s.id}:${date}` });
    }
  }
  await finishJob(q, job.id, now, 'done');
}

export async function handleSessionCheck(app: App, q: Queryable, job: Job, now: Date) {
  const sess = (await q.query<any>('select * from mentor_sessions where id=$1', [job.payload.sessionId])).rows[0];
  if (sess && sess.status === 'scheduled') {
    await q.query(`update mentor_sessions set status='missed' where id=$1`, [sess.id]);
    const s = await loadStudent(q, sess.student_id);
    if (s && !s.paused) {
      const cfg = await getConfig(q);
      const detail = `Session with ${sess.mentor_name} was due at ${friendlyIst(new Date(sess.starts_at))} and was not marked completed.`;
      for (const role of ['student', 'parent', 'cro'] as const)
        await queueMessage(q, { studentId: s.id, role, templateKey: 'session_missed', kind: 'nudge', now, cfg, dedupeBase: `sessmiss:${sess.id}`, vars: { detail } });
    }
  }
  await finishJob(q, job.id, now, 'done');
}

/** Heads-up shortly before a session ("pending" sessions), to the student and the parent. Skipped if it is no longer useful. */
export async function handleSessionReminder(app: App, q: Queryable, job: Job, now: Date) {
  const sess = (await q.query<any>('select * from mentor_sessions where id=$1', [job.payload.sessionId])).rows[0];
  // Only while the session is still ahead of us and not already done/cancelled (a reminder held by quiet hours may arrive too late).
  if (sess && sess.status === 'scheduled' && new Date(sess.starts_at).getTime() > now.getTime()) {
    const s = await loadStudent(q, sess.student_id);
    if (s && !s.paused) {
      const cfg = await getConfig(q);
      for (const role of ['student', 'parent'] as const)
        await queueMessage(q, { studentId: s.id, role, templateKey: 'session_reminder', kind: 'nudge', now, cfg, dedupeBase: `sessremind:${sess.id}`,
          vars: { mentor_name: sess.mentor_name, session_time: friendlyIst(new Date(sess.starts_at)) } });
    }
  }
  await finishJob(q, job.id, now, 'done');
}

export async function createSession(app: App, studentId: string, mentorName: string, startsAt: Date) {
  const now = await app.clock.now(); // read BEFORE the transaction: a clock query inside it would wait on itself
  return app.db.tx(async (q) => {
    const cfg = await getConfig(q);
    const r = await q.query<{ id: number }>(`insert into mentor_sessions(student_id, mentor_name, starts_at, created_at) values ($1,$2,$3,$4) returning id`, [studentId, mentorName, startsAt, now]);
    const id = r.rows[0].id;
    const at = nextAllowedTime(new Date(startsAt.getTime() + cfg.nudges.session_grace_minutes * 60_000), ...windowMinutes(cfg));
    await enqueueJob(q, { kind: 'session_check', studentId, runAt: at, now, dedupeKey: `session:${id}`, payload: { sessionId: id } });
    if (cfg.nudges.session_reminder_minutes > 0) {
      const remindAt = nextAllowedTime(new Date(Math.max(now.getTime(), startsAt.getTime() - cfg.nudges.session_reminder_minutes * 60_000)), ...windowMinutes(cfg));
      await enqueueJob(q, { kind: 'session_reminder', studentId, runAt: remindAt, now, dedupeKey: `sessremind:${id}`, payload: { sessionId: id } });
    }
    return id;
  });
}
