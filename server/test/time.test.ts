import { describe, it, expect } from 'vitest';
import { nextAllowedTime, parseHHMM, istDate, istTimeOnDayOf, isWithinWindow } from '../src/time';

const S = parseHHMM('08:00');
const E = parseHHMM('20:00');
// helper: build a UTC instant from an IST wall-clock time
const ist = (iso: string) => new Date(new Date(iso + 'Z').getTime() - 330 * 60_000);
const toIstStr = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 16);

describe('quiet hours (IST 08:00-20:00)', () => {
  it('leaves in-window times untouched', () => {
    const d = ist('2026-12-14T12:30:00');
    expect(nextAllowedTime(d, S, E)).toEqual(d);
  });
  it('10 PM -> 8 AM next day (delayed, not dropped)', () => {
    expect(toIstStr(nextAllowedTime(ist('2026-12-14T22:00:00'), S, E))).toBe('2026-12-15T08:00');
  });
  it('3 AM -> 8 AM same day', () => {
    expect(toIstStr(nextAllowedTime(ist('2026-12-14T03:00:00'), S, E))).toBe('2026-12-14T08:00');
  });
  it('exactly 20:00 is outside the window, exactly 08:00 is inside', () => {
    expect(isWithinWindow(ist('2026-12-14T20:00:00'), S, E)).toBe(false);
    expect(isWithinWindow(ist('2026-12-14T08:00:00'), S, E)).toBe(true);
    expect(isWithinWindow(ist('2026-12-14T19:59:59'), S, E)).toBe(true);
  });
  it('crosses month and year boundaries', () => {
    expect(toIstStr(nextAllowedTime(ist('2026-12-31T23:30:00'), S, E))).toBe('2027-01-01T08:00');
  });
  it('does not depend on the process timezone', () => {
    const before = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    expect(toIstStr(nextAllowedTime(ist('2026-12-14T22:00:00'), S, E))).toBe('2026-12-15T08:00');
    process.env.TZ = before;
  });
});

describe('ist helpers', () => {
  it('istDate uses the IST calendar, not UTC', () => {
    // 2026-12-14 20:00 UTC == 2026-12-15 01:30 IST
    expect(istDate(new Date('2026-12-14T20:00:00Z'))).toBe('2026-12-15');
  });
  it('istTimeOnDayOf returns the wall-clock instant', () => {
    const t = istTimeOnDayOf(ist('2026-12-14T09:10:00'), '17:00');
    expect(toIstStr(t)).toBe('2026-12-14T17:00');
  });
});
