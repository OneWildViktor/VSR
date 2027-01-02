import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const daily = readFileSync(new URL('../src/views/daily.ts', import.meta.url), 'utf8');
const weekly = readFileSync(new URL('../src/views/weekly.ts', import.meta.url), 'utf8');
const preview = readFileSync(new URL('../src/views/preview.ts', import.meta.url), 'utf8');

describe('future-week navigation guard', () => {
  it('disables the next-week control on the current week in every week view', () => {
    expect(daily).toMatch(
      /data-week-shift="7"[^>]*\$\{isCurrentWeek \? 'disabled' : ''\}/,
    );
    for (const view of [weekly, preview]) {
      expect(view).toMatch(/id="next-week"[^>]*\$\{isCurrentWeek \? 'disabled' : ''\}/);
    }
  });

  it('clamps stored week state and guards next-week clicks against future weeks', () => {
    expect(daily).toContain('clampToCurrentWeek');
    expect(daily).toContain('if (shiftBtn.disabled) return;');
    expect(daily).toContain('isFutureWeek(nextDate, settings.weekStartsOn)');
    for (const view of [weekly, preview]) {
      expect(view).toContain('clampToCurrentWeek');
      expect(view).toContain('currentWeekStart');
      expect(view).toContain('isFutureWeek(next, settings.weekStartsOn)');
    }
  });

  it('limits the week date picker to the current week and ignores future picks', () => {
    for (const view of [weekly, preview]) {
      expect(view).toMatch(/max="\$\{addDays\(currentWeek, 6\)\}"/);
      expect(view).toContain('isFutureWeek(picked, settings.weekStartsOn)');
      expect(view).toContain('weekDateInput.value = weekStart;');
    }
    expect(daily).not.toContain('week-date-input');
  });

  it('keeps previous-week navigation and the This week action working', () => {
    expect(daily).toContain('data-week-shift="-7"');
    for (const view of [weekly, preview]) {
      expect(view).toContain(
        "prevBtn.addEventListener('click', () => goToWeek(addDays(weekStart, -7)));",
      );
      expect(view).toContain('id="this-week"');
      expect(view).toContain('if (current !== weekStart) goToWeek(current);');
    }
  });
});
