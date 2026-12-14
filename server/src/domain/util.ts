import crypto from 'node:crypto';
import type { Queryable } from '../db.js';

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function normPhone(raw: string): string | null {
  const s = raw.replace(/[\s\-()]/g, '');
  if (/^\+\d{10,15}$/.test(s)) return s;
  if (/^\d{10}$/.test(s)) return '+91' + s;
  if (/^91\d{10}$/.test(s)) return '+' + s;
  return null;
}

export function naturalKey(parentPhone: string, studentName: string): string {
  return sha256(`${parentPhone}|${studentName.trim().toLowerCase().replace(/\s+/g, ' ')}`);
}

export async function addEvent(q: Queryable, studentId: string, type: string, data: object, at: Date): Promise<boolean> {
  const r = await q.query(
    `insert into events(student_id, type, data, at) values ($1,$2,$3::jsonb,$4) on conflict do nothing`,
    [studentId, type, JSON.stringify(data), at],
  );
  return r.rowCount > 0;
}

export async function hasEvent(q: Queryable, studentId: string, type: string): Promise<boolean> {
  const r = await q.query('select 1 from events where student_id=$1 and type=$2 limit 1', [studentId, type]);
  return r.rows.length > 0;
}

export interface StudentRow {
  id: string; name: string; student_phone: string | null; student_email: string | null;
  parent_name: string; parent_phone: string; parent_email: string | null;
  cro_id: string | null; paused: boolean; question_tree_version: number | null; created_at: Date;
  stage: 'awaiting_parent_form' | 'awaiting_app_install' | 'onboarding' | 'active'; stage_since: Date;
  cro_name: string | null; cro_phone: string | null; cro_email: string | null;
  trigger_source: 'payment' | 'trial'; trigger_ref: string;
}

export async function loadStudent(q: Queryable, id: string, lock = false): Promise<StudentRow | null> {
  const r = await q.query<StudentRow>(
    `select p.*, c.name as cro_name, c.phone as cro_phone, c.email as cro_email
       from student_pipeline p left join cros c on c.id = p.cro_id where p.id = $1`,
    [id],
  );
  if (lock && r.rows[0]) await q.query('select 1 from students where id=$1 for update', [id]);
  return r.rows[0] ?? null;
}
