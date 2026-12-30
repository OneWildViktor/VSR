import { describe, expect, it } from 'vitest';
import {
  EDIT_LOCK_MESSAGE,
  editLockCutoff,
  isDateEditable,
  isWeekEditable,
} from '../src/edit-lock';

describe('10-day edit lock', () => {
  const today = '2026-12-30';

  it('locks entries older than 10 days and keeps the boundary day editable', () => {
    expect(editLockCutoff(today)).toBe('2026-12-20');
    expect(isDateEditable('2026-12-20', today)).toBe(true);
    expect(isDateEditable('2026-12-21', today)).toBe(true);
    expect(isDateEditable('2026-12-30', today)).toBe(true);
    expect(isDateEditable('2026-12-19', today)).toBe(false);
  });

  it('uses the week start date for weekly report editability', () => {
    expect(isWeekEditable('2026-12-21', today)).toBe(true);
    expect(isWeekEditable('2026-12-20', today)).toBe(true);
    expect(isWeekEditable('2026-12-14', today)).toBe(false);
  });

  it('uses the expected user-facing message', () => {
    expect(EDIT_LOCK_MESSAGE).toBe('Entries older than 10 days from today cannot be edited.');
  });
});
