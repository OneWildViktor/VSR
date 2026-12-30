import { addDays, todayISO } from './dates';

export const EDIT_LOCK_DAYS = 10;
export const EDIT_LOCK_MESSAGE = 'Entries older than 10 days from today cannot be edited.';

/** Entries dated before this ISO date are locked. */
export function editLockCutoff(today = todayISO()): string {
  return addDays(today, -EDIT_LOCK_DAYS);
}

export function isDateEditable(date: string, today = todayISO()): boolean {
  return date >= editLockCutoff(today);
}

/** Weekly reports are anchored to the first day of their week. */
export function isWeekEditable(weekStart: string, today = todayISO()): boolean {
  return weekStart >= editLockCutoff(today);
}

export function showEditLockMessage(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('vsr-app-notice', { detail: { message: EDIT_LOCK_MESSAGE } }),
  );
}
