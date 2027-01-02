import { describe, expect, it } from 'vitest';
import {
  addDays,
  clampToCurrentWeek,
  currentWeekStart,
  isDateInWeek,
  isFutureWeek,
  isValidISODate,
  parseISODate,
  startOfWeek,
  toISODate,
  todayISO,
  weekDates,
} from '../src/dates';

describe('date helpers', () => {
  it('round-trips local dates without UTC drift', () => {
    const date = parseISODate('2026-12-25');
    expect(date.getFullYear()).toBe(2026);
    expect(date.getMonth()).toBe(11);
    expect(date.getDate()).toBe(25);
    expect(date.getHours()).toBe(0);
    expect(toISODate(date)).toBe('2026-12-25');
    expect(todayISO()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('rejects malformed and impossible dates', () => {
    for (const bad of ['', '2026-1-1', '25-12-2026', '2026-02-30', '2026-13-01', '2026-00-10', 'nope', '2026-12-25T00:00:00']) {
      expect(isValidISODate(bad), bad).toBe(false);
    }
    expect(isValidISODate('2024-02-29')).toBe(true);
    expect(isValidISODate(20261225)).toBe(false);
    expect(() => parseISODate('2026-02-30')).toThrow();
  });

  it('adds days across month, year and DST boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2025-02-28', 1)).toBe('2025-03-01');
    // EU DST starts on 29 March 2026; adding a day must stay on local midnight.
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30');
    expect(addDays('2026-10-24', 2)).toBe('2026-10-26');
  });

  it('finds the start of the week for Monday and Sunday starts', () => {
    // Friday 25 Dec 2026
    expect(startOfWeek('2026-12-25', 1)).toBe('2026-12-21');
    expect(startOfWeek('2026-12-25', 0)).toBe('2026-12-20');
    // Monday belongs to the week that starts that day
    expect(startOfWeek('2026-12-21', 1)).toBe('2026-12-21');
    expect(startOfWeek('2026-12-21', 0)).toBe('2026-12-20');
    // Sunday is the last day of a Monday-started week but the first of a Sunday-started week
    expect(startOfWeek('2026-12-27', 1)).toBe('2026-12-21');
    expect(startOfWeek('2026-12-27', 0)).toBe('2026-12-27');
  });

  it('lists the seven days of a week and tests membership', () => {
    const days = weekDates('2026-12-21');
    expect(days).toEqual([
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
      '2026-12-27',
    ]);
    expect(weekDates('2026-12-30', 3)).toEqual(['2026-12-30', '2026-12-31', '2027-01-01']);
    expect(isDateInWeek('2026-12-21', '2026-12-21')).toBe(true);
    expect(isDateInWeek('2026-12-27', '2026-12-21')).toBe(true);
    expect(isDateInWeek('2026-12-28', '2026-12-21')).toBe(false);
    expect(isDateInWeek('2026-12-20', '2026-12-21')).toBe(false);
  });

  it('finds the current week start for Monday and Sunday starts', () => {
    // Saturday 2 Jan 2027
    expect(currentWeekStart(1, '2027-01-02')).toBe('2026-12-28');
    expect(currentWeekStart(0, '2027-01-02')).toBe('2026-12-27');
    // Sunday 3 Jan 2027 ends the Monday-based week and starts the Sunday-based week
    expect(currentWeekStart(1, '2027-01-03')).toBe('2026-12-28');
    expect(currentWeekStart(0, '2027-01-03')).toBe('2027-01-03');
    expect(currentWeekStart(1, '2027-01-04')).toBe('2027-01-04');
  });

  it('detects future weeks relative to the week containing today', () => {
    const today = '2027-01-02';
    // Monday-based: Sun 3 Jan still belongs to the current week.
    expect(isFutureWeek('2027-01-02', 1, today)).toBe(false);
    expect(isFutureWeek('2027-01-03', 1, today)).toBe(false);
    expect(isFutureWeek('2027-01-04', 1, today)).toBe(true);
    expect(isFutureWeek('2026-12-27', 1, today)).toBe(false);
    // Sunday-based: Sat 2 Jan is the last day; Sun 3 Jan is the next week.
    expect(isFutureWeek('2027-01-02', 0, today)).toBe(false);
    expect(isFutureWeek('2027-01-03', 0, today)).toBe(true);
  });

  it('clamps future-week dates to today and leaves others unchanged', () => {
    const today = '2027-01-02';
    expect(clampToCurrentWeek('2026-12-15', 1, today)).toBe('2026-12-15');
    expect(clampToCurrentWeek('2027-01-03', 1, today)).toBe('2027-01-03');
    expect(clampToCurrentWeek('2027-01-04', 1, today)).toBe(today);
    expect(clampToCurrentWeek('2027-01-03', 0, today)).toBe(today);
  });
});
