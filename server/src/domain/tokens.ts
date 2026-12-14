import crypto from 'node:crypto';
import type { Queryable } from '../db.js';
import { sha256 } from './util.js';

export type Purpose = 'parent_form' | 'apk' | 'student_session';

/** 256 bits of randomness. Only the hash is stored, so a DB leak does not leak usable links. */
export async function issueToken(q: Queryable, studentId: string, purpose: Purpose, ttlMs: number, now: Date): Promise<string> {
  const raw = crypto.randomBytes(32).toString('base64url');
  await q.query(
    `insert into link_tokens(student_id, purpose, token_hash, expires_at, created_at) values ($1,$2,$3,$4,$5)`,
    [studentId, purpose, sha256(raw), new Date(now.getTime() + ttlMs), now],
  );
  return raw;
}

export type TokenResult =
  | { ok: true; tokenId: string; studentId: string; usedAt: Date | null }
  | { ok: false; reason: 'invalid' | 'expired' | 'revoked' };

/** Looks the token up by hash. The caller only ever learns data about the ONE student the token is bound to. */
export async function resolveToken(q: Queryable, raw: string, purpose: Purpose, now: Date, lock = false): Promise<TokenResult> {
  if (!raw || raw.length < 20 || raw.length > 100) return { ok: false, reason: 'invalid' };
  const r = await q.query<any>(
    `select id, student_id, expires_at, used_at, revoked_at from link_tokens where token_hash=$1 and purpose=$2 ${lock ? 'for update' : ''}`,
    [sha256(raw), purpose],
  );
  const t = r.rows[0];
  if (!t) return { ok: false, reason: 'invalid' };
  if (t.revoked_at) return { ok: false, reason: 'revoked' };
  if (new Date(t.expires_at).getTime() <= now.getTime()) return { ok: false, reason: 'expired' };
  return { ok: true, tokenId: t.id, studentId: t.student_id, usedAt: t.used_at };
}
