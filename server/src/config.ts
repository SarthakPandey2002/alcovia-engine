import { z } from 'zod';
import type { Queryable } from './db.js';
import { parseHHMM } from './time.js';

const hhmm = z.string().refine((s) => { try { parseHHMM(s); return true; } catch { return false; } }, 'must be HH:MM');
const chain = z.array(z.enum(['whatsapp', 'sms'])).min(0).max(2);
const delivery = z.object({ chain, email: z.boolean() });

/** Everything an ops person may tune lives here, edited from the admin panel. Nothing is hard-coded. */
export const AutomationConfig = z.object({
  reminder_interval_minutes: z.number().int().min(1).max(10080),
  max_reminders: z.number().int().min(0).max(50),
  escalation_wait_minutes: z.number().int().min(1).max(10080), // wait after the last reminder before escalating
  window_start: hhmm, // quiet hours: messages go out only inside [start, end) IST
  window_end: hhmm,
  link_ttl_hours: z.number().int().min(1).max(720),
  stuck_threshold_hours: z.number().int().min(1).max(720), // "needs attention" if a student sits in a stage longer
  delivery: z.object({ parent: delivery, student: delivery, cro: delivery }),
  retry: z.object({
    max_attempts: z.number().int().min(1).max(10),
    backoff_minutes: z.array(z.number().min(0)).min(1),
  }),
  nudges: z.object({
    daily_log_time: hhmm,                     // when we check "was today's study log submitted?"
    parent_nudge_delay_minutes: z.number().int().min(1),
    inactivity_days: z.number().int().min(1),  // consecutive missed logs before the CRO is told
    session_grace_minutes: z.number().int().min(0),
    session_reminder_minutes: z.number().int().min(0).max(1440), // reminder this long before a mentor session (0 = off)
  }),
  mock: z.object({ down_channels: z.array(z.enum(['whatsapp', 'sms', 'email'])) }), // simulate provider outage
});
export type AutomationConfig = z.infer<typeof AutomationConfig>;

export const DEFAULT_CONFIG: AutomationConfig = {
  reminder_interval_minutes: 240,
  max_reminders: 4,
  escalation_wait_minutes: 240,
  window_start: '08:00',
  window_end: '20:00',
  link_ttl_hours: 72,
  stuck_threshold_hours: 24,
  delivery: {
    parent: { chain: ['whatsapp', 'sms'], email: true },
    student: { chain: ['whatsapp', 'sms'], email: false },
    cro: { chain: ['whatsapp'], email: true },
  },
  retry: { max_attempts: 3, backoff_minutes: [1, 5, 15] },
  nudges: { daily_log_time: '17:00', parent_nudge_delay_minutes: 120, inactivity_days: 3, session_grace_minutes: 15, session_reminder_minutes: 30 },
  mock: { down_channels: [] },
};

export async function getConfig(q: Queryable): Promise<AutomationConfig> {
  const r = await q.query<{ value: any }>("select value from settings where key = 'automation'");
  const stored = r.rows[0]?.value ?? {};
  return deepMerge(DEFAULT_CONFIG, stored) as AutomationConfig;
}

export async function saveConfig(q: Queryable, patch: unknown): Promise<AutomationConfig> {
  const current = await getConfig(q);
  const merged = AutomationConfig.parse(deepMerge(current, patch));
  if (parseHHMM(merged.window_start) >= parseHHMM(merged.window_end)) {
    throw new Error('window_start must be earlier than window_end');
  }
  await q.query(
    `insert into settings(key, value) values ('automation', $1::jsonb)
     on conflict (key) do update set value = excluded.value`,
    [JSON.stringify(merged)],
  );
  return merged;
}

export function windowMinutes(c: AutomationConfig): [number, number] {
  return [parseHHMM(c.window_start), parseHHMM(c.window_end)];
}

function deepMerge(base: any, patch: any): any {
  if (Array.isArray(patch) || patch === null || typeof patch !== 'object') return patch === undefined ? base : patch;
  const out: any = { ...(base && typeof base === 'object' && !Array.isArray(base) ? base : {}) };
  for (const k of Object.keys(patch)) out[k] = deepMerge(out[k], patch[k]);
  return out;
}
