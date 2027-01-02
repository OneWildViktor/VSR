import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatDayMedium, formatMoney } from '../src/format';
import { bestDayHint, worstDaysHint } from '../src/views/weekly';

const weekly = readFileSync(new URL('../src/views/weekly.ts', import.meta.url), 'utf8');

describe('Weekly highlights best-day hint', () => {
  it('formats the best day with the app day and currency formats', () => {
    const hint = bestDayHint({ date: '2026-12-29', grossSales: 945.98 }, 'GBP');
    expect(hint).toBe(
      `Best day: ${formatDayMedium('2026-12-29')} · ${formatMoney(945.98, 'GBP')} takings`,
    );
    expect(hint).toContain('£945.98');
  });

  it('formats non-GBP currencies consistently', () => {
    const hint = bestDayHint({ date: '2026-12-29', grossSales: 1200 }, 'EUR');
    expect(hint).toBe(
      `Best day: ${formatDayMedium('2026-12-29')} · ${formatMoney(1200, 'EUR')} takings`,
    );
  });

  it('shows a short fallback when no daily takings exist', () => {
    expect(bestDayHint(null, 'GBP')).toBe('No daily takings recorded this week yet.');
  });

  it('renders the hint as a field-hint below the highlights textarea', () => {
    const bodyStart = weekly.indexOf('const sectionBodyHtml');
    const body = weekly.slice(bodyStart);
    const highlightsStart = body.indexOf("case 'highlights':");
    const roadworksStart = body.indexOf("case 'roadworks':", highlightsStart);
    expect(highlightsStart).toBeGreaterThan(-1);
    expect(roadworksStart).toBeGreaterThan(highlightsStart);
    const highlightsCase = body.slice(highlightsStart, roadworksStart);
    const textareaIndex = highlightsCase.indexOf("reportTextareaHtml('weekly-highlights'");
    const hintIndex = highlightsCase.indexOf('data-best-day-hint');
    expect(textareaIndex).toBeGreaterThan(-1);
    expect(hintIndex).toBeGreaterThan(textareaIndex);
    expect(highlightsCase).toMatch(
      /<p class="field-hint" data-best-day-hint>\$\{esc\(bestDaySentence\)\}<\/p>/,
    );
    expect(weekly).toContain('const bestDaySentence = bestDayHint(summary.bestDay, currency);');
  });

  it('leaves the reasons comparison hint untouched', () => {
    expect(weekly).toMatch(
      /<p class="field-hint" data-comparison-hint>\$\{esc\(comparisonSentence\)\}<\/p>/,
    );
  });
});

describe('Weekly roadworks worst-days hint', () => {
  const day = (date: string, grossSales: number | null) => ({
    date,
    entry: grossSales === null ? null : { grossSales },
  });

  it('ranks the two lowest recorded days ascending and skips missing days', () => {
    const hint = worstDaysHint(
      [
        day('2026-12-28', 900),
        day('2026-12-29', 380),
        day('2026-12-30', null),
        day('2026-12-31', 412.1),
        day('2027-01-01', 650),
      ],
      'GBP',
    );
    expect(hint).toBe(
      `Worst days: ${formatDayMedium('2026-12-29')} · ${formatMoney(380, 'GBP')} · ${formatDayMedium('2026-12-31')} · ${formatMoney(412.1, 'GBP')}`,
    );
    expect(hint).toContain('£380.00');
    expect(hint).toContain('£412.10');
  });

  it('breaks ties deterministically by earliest date', () => {
    const hint = worstDaysHint(
      [
        day('2026-12-31', 400),
        day('2026-12-29', 400),
        day('2026-12-30', 400),
      ],
      'GBP',
    );
    expect(hint).toBe(
      `Worst days: ${formatDayMedium('2026-12-29')} · ${formatMoney(400, 'GBP')} · ${formatDayMedium('2026-12-30')} · ${formatMoney(400, 'GBP')}`,
    );
  });

  it('shows a single recorded day when only one exists', () => {
    const hint = worstDaysHint([day('2026-12-29', 512.5), day('2026-12-30', null)], 'GBP');
    expect(hint).toBe(
      `Worst days: ${formatDayMedium('2026-12-29')} · ${formatMoney(512.5, 'GBP')}`,
    );
  });

  it('shows a short fallback when no daily entries exist', () => {
    expect(
      worstDaysHint([day('2026-12-28', null), day('2026-12-29', null)], 'GBP'),
    ).toBe('No daily takings recorded this week yet.');
  });

  it('renders the hint as a field-hint below the roadworks textarea', () => {
    const bodyStart = weekly.indexOf('const sectionBodyHtml');
    const body = weekly.slice(bodyStart);
    const roadworksStart = body.indexOf("case 'roadworks':");
    const sicknessStart = body.indexOf("case 'sickness':", roadworksStart);
    expect(roadworksStart).toBeGreaterThan(-1);
    expect(sicknessStart).toBeGreaterThan(roadworksStart);
    const roadworksCase = body.slice(roadworksStart, sicknessStart);
    const textareaIndex = roadworksCase.indexOf("reportTextareaHtml('weekly-roadworks'");
    const hintIndex = roadworksCase.indexOf('data-worst-days-hint');
    expect(textareaIndex).toBeGreaterThan(-1);
    expect(hintIndex).toBeGreaterThan(textareaIndex);
    expect(roadworksCase).toMatch(
      /<p class="field-hint" data-worst-days-hint>\$\{esc\(worstDaysSentence\)\}<\/p>/,
    );
    expect(weekly).toContain('const worstDaysSentence = worstDaysHint(summary.days, currency);');
  });
});
