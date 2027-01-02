import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const daily = readFileSync(new URL('../src/views/daily.ts', import.meta.url), 'utf8');
const weekly = readFileSync(new URL('../src/views/weekly.ts', import.meta.url), 'utf8');

describe('page-head copy', () => {
  it('keeps the Daily eyebrow without a page-head subtitle', () => {
    expect(daily).toContain('<p class="eyebrow">Daily summary</p>');
    expect(daily).not.toContain('Weekly reports build themselves from these entries.');
    expect(daily).not.toContain('class="lede"');
  });

  it('keeps the Weekly eyebrow without a page-head subtitle', () => {
    expect(weekly).toContain('<p class="eyebrow">Weekly wrap-up</p>');
    expect(weekly).not.toContain("Log the week's total and write each report section.");
    expect(weekly).not.toContain('class="lede"');
  });
});
