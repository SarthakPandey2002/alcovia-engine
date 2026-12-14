/**
 * All scheduling is done in IST (UTC+05:30, no DST) using pure arithmetic on epoch milliseconds.
 * We never use the server's local timezone, so behaviour is identical on a laptop in India,
 * a UTC container on Render, or anywhere else.
 */
const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** "08:00" -> 480 (minutes since IST midnight) */
export function parseHHMM(s: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!m) throw new Error(`Invalid HH:MM time: ${s}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

function msOfIstDay(d: Date): number {
  return (((d.getTime() + IST_MS) % DAY_MS) + DAY_MS) % DAY_MS;
}

/**
 * Returns `d` if it falls inside the sending window [start, end) IST,
 * otherwise the next moment the window opens. A 10 PM reminder returns 8 AM next day:
 * it is delayed, never dropped and never sent at night.
 */
export function nextAllowedTime(d: Date, startMin: number, endMin: number): Date {
  if (!(startMin < endMin)) throw new Error('Quiet-hours window must have start < end');
  const ms = msOfIstDay(d);
  const start = startMin * 60_000;
  const end = endMin * 60_000;
  if (ms >= start && ms < end) return d;
  if (ms < start) return new Date(d.getTime() + (start - ms));
  return new Date(d.getTime() + (DAY_MS - ms) + start);
}

export function isWithinWindow(d: Date, startMin: number, endMin: number): boolean {
  return nextAllowedTime(d, startMin, endMin).getTime() === d.getTime();
}

/** IST calendar date as YYYY-MM-DD */
export function istDate(d: Date): string {
  return new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
}

/** The instant (UTC) at which IST wall-clock `hhmm` occurs on the IST calendar date of `d`. */
export function istTimeOnDayOf(d: Date, hhmm: string): Date {
  const dayStartUtc = d.getTime() + IST_MS - msOfIstDay(d) - IST_MS; // IST midnight as UTC ms
  return new Date(dayStartUtc + parseHHMM(hhmm) * 60_000);
}

export function formatIst(d: Date): string {
  return new Date(d.getTime() + IST_MS).toISOString().replace('T', ' ').slice(0, 16) + ' IST';
}

/** For people reading a message: "14 Dec, 4:40 pm IST" (never a raw UTC timestamp). */
export function friendlyIst(d: Date): string {
  return d.toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) + ' IST';
}

/** 98h -> "4 days 2 hours", 90min -> "1 hour 30 minutes". */
export function humanDuration(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
  const part = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (d > 0) return h ? `${part(d, 'day')} ${part(h, 'hour')}` : part(d, 'day');
  if (h > 0) return m ? `${part(h, 'hour')} ${part(m, 'minute')}` : part(h, 'hour');
  return part(m, 'minute');
}
