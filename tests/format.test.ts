import { describe, expect, it } from 'vitest';
import {
  formatPdfCompact,
  formatPdfCompactMoney,
  formatPdfDay,
  formatPdfDayCompact,
  formatPdfDayLong,
  formatPdfGenerated,
  formatPdfHours,
  formatPdfInt,
  formatPdfMoney,
  formatPdfPercent,
  formatPdfWeekRange,
  formatSignedPercent,
  formatWeekRange,
  isValidCurrency,
} from '../src/format';
import { sanitizePdfText } from '../src/report';

describe('PDF formatting', () => {
  it('formats money with a safe symbol or currency code', () => {
    expect(formatPdfMoney(19721.8, 'GBP')).toBe('£19,721.80');
    expect(formatPdfMoney(-50, 'USD')).toBe('-$50.00');
    expect(formatPdfMoney(1234.5, 'EUR')).toBe('€1,234.50');
    expect(formatPdfMoney(1234.5, 'ZAR')).toBe('ZAR 1,234.50');
    expect(formatPdfMoney(0, 'JPY')).toBe('¥0.00');
  });

  it('formats compact numbers and chart labels', () => {
    expect(formatPdfCompact(0)).toBe('0');
    expect(formatPdfCompact(850.4)).toBe('850');
    expect(formatPdfCompact(1200)).toBe('1.2k');
    expect(formatPdfCompact(-1200)).toBe('-1.2k');
    expect(formatPdfCompact(3_450_000)).toBe('3.5M');
    expect(formatPdfCompactMoney(5910.8, 'GBP')).toBe('£5.9k');
    expect(formatPdfCompactMoney(-1200, 'USD')).toBe('-$1.2k');
    expect(formatPdfCompactMoney(1200, 'ZAR')).toBe('1.2k');
  });

  it('formats counts, percentages and hours', () => {
    expect(formatPdfInt(2730)).toBe('2,730');
    expect(formatPdfPercent(0.283)).toBe('28.3%');
    expect(formatPdfPercent(0)).toBe('0.0%');
    expect(formatPdfHours(250.5)).toBe('250.5 h');
    expect(formatPdfHours(64)).toBe('64 h');
    expect(formatPdfHours(12.345)).toBe('12.35 h');
    expect(formatSignedPercent(12.4, 'en-US')).toBe('+12.4%');
    expect(formatSignedPercent(-8.1, 'en-US')).toBe('−8.1%');
  });

  it('formats dates in a fixed English style for the PDF', () => {
    expect(formatPdfDay('2026-12-21')).toBe('Mon 21 Dec');
    expect(formatPdfDayCompact('2026-12-26')).toBe('Sat 26');
    expect(formatPdfDayLong('2026-12-23')).toBe('Wednesday 23 December');
    expect(formatPdfWeekRange('2026-12-21')).toBe('21 Dec 2026 – 27 Dec 2026');
    expect(formatPdfWeekRange('2026-12-28')).toBe('28 Dec 2026 – 3 Jan 2027');
    expect(formatPdfGenerated(new Date(2026, 11, 25, 18, 30))).toBe('25 Dec 2026, 18:30');
  });
});

describe('UI locale formatting', () => {
  it('formats week ranges using the chosen locale', () => {
    const range = formatWeekRange('2026-12-21', 'en-US');
    expect(range).toContain('2026');
    expect(range).toContain('–');
    expect(range.length).toBeGreaterThan(12);
  });

  it('validates ISO-shaped currency codes', () => {
    expect(isValidCurrency('USD')).toBe(true);
    expect(isValidCurrency('eur')).toBe(true);
    expect(isValidCurrency('US')).toBe(false);
    expect(isValidCurrency('US1')).toBe(false);
    expect(isValidCurrency('EURO')).toBe(false);
    expect(isValidCurrency('')).toBe(false);
  });
});

describe('PDF text sanitising', () => {
  it('keeps WinAnsi characters and common punctuation', () => {
    expect(sanitizePdfText('Café — “quoted” £5.9k… naïve')).toBe('Café — “quoted” £5.9k… naïve');
    expect(sanitizePdfText('Line 1\r\nLine 2\tend')).toBe('Line 1\nLine 2 end');
  });

  it('replaces unsupported characters instead of throwing', () => {
    expect(sanitizePdfText('A → B')).toBe('A -> B');
    expect(sanitizePdfText('5 − 3')).toBe('5 - 3');
    expect(sanitizePdfText('₹100')).toBe('?100');
    expect(sanitizePdfText('Great day 🎉🚀')).toBe('Great day ');
    expect(sanitizePdfText('zero\u200bwidth\u00a0space')).toBe('zerowidth space');
  });
});
