import type { WeekStartDay } from './types';

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Local calendar date -> YYYY-MM-DD (never UTC, so the day can't shift). */
export function toISODate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseISODate(iso: string): Date {
  const match = ISO_DATE_RE.exec(iso);
  if (!match) throw new Error(`Invalid date: ${iso}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new Error(`Invalid date: ${iso}`);
  }
  return date;
}

export function isValidISODate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    parseISODate(value);
    return true;
  } catch {
    return false;
  }
}

export function todayISO(): string {
  return toISODate(new Date());
}

export function addDays(iso: string, days: number): string {
  const date = parseISODate(iso);
  date.setDate(date.getDate() + days);
  return toISODate(date);
}

/** The ISO date of the first day of the week that contains `iso`. */
export function startOfWeek(iso: string, weekStartsOn: WeekStartDay): string {
  const date = parseISODate(iso);
  const diff = (date.getDay() - weekStartsOn + 7) % 7;
  date.setDate(date.getDate() - diff);
  return toISODate(date);
}

export function weekDates(weekStart: string, count = 7): string[] {
  return Array.from({ length: count }, (_, index) => addDays(weekStart, index));
}

export function isDateInWeek(iso: string, weekStart: string): boolean {
  const end = addDays(weekStart, 7);
  return iso >= weekStart && iso < end;
}

/** The start of the week that contains `today`. */
export function currentWeekStart(weekStartsOn: WeekStartDay, today = todayISO()): string {
  return startOfWeek(today, weekStartsOn);
}

/** True when `iso` falls in a week that starts after the week containing `today`. */
export function isFutureWeek(iso: string, weekStartsOn: WeekStartDay, today = todayISO()): boolean {
  return startOfWeek(iso, weekStartsOn) > startOfWeek(today, weekStartsOn);
}

/** Clamp a date so it can never land in a future week; future dates fall back to `today`. */
export function clampToCurrentWeek(
  iso: string,
  weekStartsOn: WeekStartDay,
  today = todayISO(),
): string {
  return isFutureWeek(iso, weekStartsOn, today) ? today : iso;
}
