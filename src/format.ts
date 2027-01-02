const DEFAULT_LOCALE =
  typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US';

const EN_GB = 'en-GB';

export interface MoneyOptions {
  locale?: string;
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
}

export const SUPPORTED_CURRENCIES = ['GBP', 'USD', 'EUR'] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];
export const DEFAULT_CURRENCY: SupportedCurrency = 'GBP';

export function isSupportedCurrency(value: string): value is SupportedCurrency {
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(value);
}

/** Trim/uppercase supported values; anything else falls back to GBP. */
export function normalizeCurrency(value: unknown): SupportedCurrency {
  if (typeof value === 'string') {
    const code = value.trim().toUpperCase();
    if (isSupportedCurrency(code)) return code;
  }
  return DEFAULT_CURRENCY;
}

export function currencySymbol(currency: string, locale = DEFAULT_LOCALE): string {
  try {
    const parts = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
    }).formatToParts(0);
    return parts.find((part) => part.type === 'currency')?.value ?? currency;
  } catch {
    return currency;
  }
}

export function formatMoney(value: number, currency: string, opts: MoneyOptions = {}): string {
  const { locale = DEFAULT_LOCALE, ...numberFormat } = opts;
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, ...numberFormat }).format(value);
  } catch {
    return `${currency} ${formatNumber(value, { locale, ...numberFormat })}`;
  }
}

export function formatCompactMoney(value: number, currency: string, locale = DEFAULT_LOCALE): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(value);
  } catch {
    return `${formatNumber(value, { locale, maximumFractionDigits: 0 })}`;
  }
}

interface NumberOptions {
  locale?: string;
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
}

function formatNumber(value: number, opts: NumberOptions = {}): string {
  const { locale = DEFAULT_LOCALE, ...numberFormat } = opts;
  return new Intl.NumberFormat(locale, numberFormat).format(value);
}

export function formatInteger(value: number, locale = DEFAULT_LOCALE): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value);
}

/** ratio is 0.256 for 25.6% */
function formatPercent(ratio: number, locale = DEFAULT_LOCALE): string {
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(ratio);
}

export function formatHours(hours: number, locale = DEFAULT_LOCALE): string {
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(hours)} h`;
}

export function formatSignedPercent(value: number, locale = DEFAULT_LOCALE): string {
  const formatted = formatPercent(Math.abs(value) / 100, locale);
  return `${value >= 0 ? '+' : '−'}${formatted}`;
}

function dateFromISO(iso: string): Date {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year, month - 1, day);
}

export function formatWeekdayShort(iso: string, locale = DEFAULT_LOCALE): string {
  return new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(dateFromISO(iso));
}

export function formatDayOfMonth(iso: string, locale = DEFAULT_LOCALE): string {
  return new Intl.DateTimeFormat(locale, { day: 'numeric' }).format(dateFromISO(iso));
}

export function formatDayShort(iso: string, locale = DEFAULT_LOCALE): string {
  // "Mon 21"
  const date = dateFromISO(iso);
  const parts = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric' }).formatToParts(date);
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? '';
  const day = parts.find((p) => p.type === 'day')?.value ?? '';
  return `${weekday} ${day}`;
}

export function formatDayMedium(iso: string, locale = DEFAULT_LOCALE): string {
  // "Mon, 21 Dec" (or locale equivalent)
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(dateFromISO(iso));
}

export function formatDateFull(iso: string, locale = DEFAULT_LOCALE): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(dateFromISO(iso));
}

export function formatWeekRange(weekStart: string, locale = DEFAULT_LOCALE): string {
  const start = dateFromISO(weekStart);
  const end = dateFromISO(weekStart);
  end.setDate(end.getDate() + 6);
  const fmt = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  return `${fmt.format(start)} – ${fmt.format(end)}`;
}

const PDF_CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  CNY: '¥',
  CAD: 'C$',
  AUD: 'A$',
  NZD: 'NZ$',
  HKD: 'HK$',
  SGD: 'S$',
  MXN: 'MX$',
  BRL: 'R$',
};

export function formatPdfMoney(value: number, currency: string): string {
  const amount = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(value));
  const sign = value < 0 ? '-' : '';
  const code = currency.toUpperCase();
  const symbol = PDF_CURRENCY_SYMBOLS[code];
  return symbol ? `${sign}${symbol}${amount}` : `${sign}${code} ${amount}`;
}

/** Compact number for chart labels: 850, 1.2k, 3.4M */
export function formatPdfCompact(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}k`;
  return `${sign}${Math.round(abs)}`;
}

/** Compact chart label with the currency symbol when it is safe for WinAnsi. */
export function formatPdfCompactMoney(value: number, currency: string): string {
  const symbol = PDF_CURRENCY_SYMBOLS[currency.toUpperCase()];
  const compact = formatPdfCompact(value);
  if (!symbol) return compact;
  return compact.startsWith('-') ? `-${symbol}${compact.slice(1)}` : `${symbol}${compact}`;
}

export function formatPdfInt(value: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value);
}

export function formatPdfPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

export function formatPdfHours(hours: number): string {
  const rounded = Math.round(hours * 100) / 100;
  return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(rounded)} h`;
}

function enGbParts(iso: string, options: Intl.DateTimeFormatOptions): Record<string, string> {
  const date = dateFromISO(iso);
  const parts = new Intl.DateTimeFormat(EN_GB, options).formatToParts(date);
  const result: Record<string, string> = {};
  for (const part of parts) result[part.type] = part.value;
  return result;
}

/** "Mon 21 Dec" */
export function formatPdfDay(iso: string): string {
  const p = enGbParts(iso, { weekday: 'short', day: 'numeric', month: 'short' });
  return `${p.weekday} ${p.day} ${p.month}`;
}

/** "Monday 21 December" */
export function formatPdfDayLong(iso: string): string {
  const p = enGbParts(iso, { weekday: 'long', day: 'numeric', month: 'long' });
  return `${p.weekday} ${p.day} ${p.month}`;
}

/** "Mon 21" – compact chart label */
export function formatPdfDayCompact(iso: string): string {
  const p = enGbParts(iso, { weekday: 'short', day: 'numeric' });
  return `${p.weekday} ${p.day}`;
}

/** "21 Dec 2026 – 27 Dec 2026" */
export function formatPdfWeekRange(weekStart: string): string {
  const start = dateFromISO(weekStart);
  const end = dateFromISO(weekStart);
  end.setDate(end.getDate() + 6);
  const fmt = new Intl.DateTimeFormat(EN_GB, { day: 'numeric', month: 'short', year: 'numeric' });
  const one = fmt.formatToParts(start);
  const two = fmt.formatToParts(end);
  const pick = (parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  const a = `${pick(one, 'day')} ${pick(one, 'month')} ${pick(one, 'year')}`;
  const b = `${pick(two, 'day')} ${pick(two, 'month')} ${pick(two, 'year')}`;
  return `${a} – ${b}`;
}

export function formatPdfGenerated(date: Date): string {
  const parts = new Intl.DateTimeFormat(EN_GB, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('day')} ${pick('month')} ${pick('year')}, ${pick('hour')}:${pick('minute')}`;
}
