import { addDays, startOfWeek, weekDates } from './dates';
import {
  REFUND_TYPES,
  type AppData,
  type DailyEntry,
  type G4sCollection,
  type PlatformRefundStatus,
  type Refund,
  type RefundType,
  type TillEventOption,
} from './types';

export interface RefundTotals {
  count: number;
  total: number;
}

export interface RefundSummary {
  count: number;
  total: number;
  byType: Record<RefundType, RefundTotals>;
  byStatus: Record<PlatformRefundStatus, RefundTotals>;
}

function emptyRefundTotals(): RefundTotals {
  return { count: 0, total: 0 };
}

function addRefund(target: RefundTotals, amount: number): void {
  target.count += 1;
  target.total += amount;
}

/** Only till events explicitly marked as Refund count toward refund totals. */
export function tillEventCountsAsRefund(options: readonly TillEventOption[]): boolean {
  return options.includes('refund');
}

/** Platform refunds count unless the dispute was won; Not disputed counts as refunded. */
export function platformRefundCountsAsRefund(status: PlatformRefundStatus): boolean {
  return status !== 'dispute-won';
}

/** Whether an amount contributes to the total refund amount. */
export function refundCountsAsRefund(refund: Refund): boolean {
  return refund.type === 'store'
    ? tillEventCountsAsRefund(refund.options)
    : platformRefundCountsAsRefund(refund.status);
}

/** Sum refunds that count toward the total refund amount. */
export function summarizeRefunds(refunds: readonly Refund[]): RefundSummary {
  const summary: RefundSummary = {
    count: 0,
    total: 0,
    byType: {
      store: emptyRefundTotals(),
      deliveroo: emptyRefundTotals(),
      ubereats: emptyRefundTotals(),
      justeat: emptyRefundTotals(),
    },
    byStatus: {
      disputed: emptyRefundTotals(),
      'dispute-won': emptyRefundTotals(),
      'dispute-lost': emptyRefundTotals(),
      'not-disputed': emptyRefundTotals(),
      'unable-to-dispute': emptyRefundTotals(),
    },
  };
  for (const refund of refunds) {
    if (refundCountsAsRefund(refund)) {
      summary.count += 1;
      summary.total += refund.amount;
      addRefund(summary.byType[refund.type], refund.amount);
    }
    if (refund.type !== 'store') {
      addRefund(summary.byStatus[refund.status], refund.amount);
    }
  }
  return summary;
}

export function totalRefundAmount(refunds: readonly Refund[]): number {
  let total = 0;
  for (const refund of refunds) {
    if (refundCountsAsRefund(refund)) total += refund.amount;
  }
  return total;
}

export interface DayMetrics {
  grossSales: number;
  totalRefunds: number;
  /** Daily takings divided by orders (the company calls this average order value). */
  averageOrderValue: number | null;
  /** Daily takings divided by labour hours. */
  salesPerLaborHour: number | null;
  /** actual − expected when both cash figures were entered */
  cashVariance: number | null;
}

export function entryMetrics(entry: DailyEntry): DayMetrics {
  const grossSales = entry.grossSales;
  return {
    grossSales,
    totalRefunds: totalRefundAmount(entry.refunds),
    averageOrderValue: entry.transactions > 0 ? grossSales / entry.transactions : null,
    salesPerLaborHour:
      entry.laborHours !== null && entry.laborHours > 0 ? grossSales / entry.laborHours : null,
    cashVariance:
      entry.expectedCash !== null && entry.actualCash !== null
        ? entry.actualCash - entry.expectedCash
        : null,
  };
}

/**
 * Dates in the week that have recorded takings but are missing either the
 * expected or actual cash figure in their cash reconciliation.
 */
export function missingCashReconciliationDates(summary: WeekSummary): string[] {
  return summary.days
    .filter((day) => {
      const entry = day.entry;
      if (!entry || entry.grossSales <= 0) return false;
      return entry.expectedCash === null || entry.actualCash === null;
    })
    .map((day) => day.date);
}

export interface WeekDay {
  date: string;
  entry: DailyEntry | null;
}

export interface WeekSummary {
  weekStart: string;
  days: WeekDay[];
  recordedDays: number;
  missingDays: string[];
  /** Sum of daily takings (gross) recorded in daily summaries. */
  totalGross: number;
  /** Total weekly takings logged at the end of the week, if any. */
  loggedWeeklyTakings: number | null;
  /** Logged weekly takings if present, otherwise the sum of daily takings; null when nothing is recorded. */
  totalTakings: number | null;
  incomplete: boolean;
  g4sCollection: G4sCollection | null;
  totalPayrollCost: number | null;
  /** Total payroll cost as a percentage of total takings; null when it cannot be calculated. */
  labourCostPct: number | null;
  totalTransactions: number;
  totalRefunds: number;
  refunds: RefundSummary;
  /** null when no recorded day included labour hours */
  totalLaborHours: number | null;
  averageOrderValue: number | null;
  salesPerLaborHour: number | null;
  /** Day with the highest daily takings (earliest in case of a tie). */
  bestDay: { date: string; grossSales: number } | null;
  /** Cash reconciliation totals; null when no day recorded that figure. */
  expectedCashTotal: number | null;
  actualCashTotal: number | null;
  cashVarianceTotal: number | null;
  totalPostOfficeDeposits: number | null;
}

/**
 * The total takings used for weekly comparisons: the logged total weekly
 * takings when present, otherwise the sum of that week's daily takings.
 * Returns null when the week has neither.
 */
export function weekEffectiveTakings(data: AppData, weekStart: string): number | null {
  const start = startOfWeek(weekStart, data.settings.weekStartsOn);
  const logged = data.weeklyReports[start]?.weeklyTakings ?? null;
  if (logged !== null) return logged;

  let sum = 0;
  let daysWithEntries = 0;
  for (const date of weekDates(start)) {
    const entry = data.entries[date];
    if (!entry) continue;
    sum += entry.grossSales;
    daysWithEntries += 1;
  }
  return daysWithEntries > 0 ? sum : null;
}

/** Count distinct weeks with a recorded total from daily entries or total-only weeks. */
export function countRecordedWeeks(data: AppData): number {
  const weekStarts = new Set<string>();
  for (const date of Object.keys(data.entries)) {
    weekStarts.add(startOfWeek(date, data.settings.weekStartsOn));
  }
  for (const weekStart of Object.keys(data.weeklyReports)) {
    weekStarts.add(startOfWeek(weekStart, data.settings.weekStartsOn));
  }
  let count = 0;
  for (const weekStart of weekStarts) {
    if (weekEffectiveTakings(data, weekStart) !== null) count += 1;
  }
  return count;
}

/** Aggregate all recorded daily entries for the week starting on `weekStart`. */
export function summarizeWeek(data: AppData, weekStart: string): WeekSummary {
  const normalizedStart = startOfWeek(weekStart, data.settings.weekStartsOn);
  const days: WeekDay[] = weekDates(normalizedStart).map((date) => ({
    date,
    entry: data.entries[date] ?? null,
  }));

  const recorded = days.filter(
    (day): day is { date: string; entry: DailyEntry } => day.entry !== null,
  );

  let totalGross = 0;
  let totalTransactions = 0;
  let totalLaborHours = 0;
  let laborGross = 0;
  let hasLaborHours = false;
  let bestDay: WeekSummary['bestDay'] = null;
  const allRefunds: Refund[] = [];
  let expectedSum = 0;
  let expectedCount = 0;
  let actualSum = 0;
  let actualCount = 0;
  let poSum = 0;
  let poCount = 0;

  for (const { date, entry } of recorded) {
    const gross = entry.grossSales;
    totalGross += gross;
    totalTransactions += entry.transactions;
    allRefunds.push(...entry.refunds);
    if (entry.laborHours !== null) {
      hasLaborHours = true;
      totalLaborHours += entry.laborHours;
      laborGross += gross;
    }
    if (bestDay === null || gross > bestDay.grossSales) {
      bestDay = { date, grossSales: gross };
    }
    if (entry.expectedCash !== null) {
      expectedSum += entry.expectedCash;
      expectedCount += 1;
    }
    if (entry.actualCash !== null) {
      actualSum += entry.actualCash;
      actualCount += 1;
    }
    if (entry.postOfficeDeposit !== null) {
      poSum += entry.postOfficeDeposit;
      poCount += 1;
    }
  }

  const refunds = summarizeRefunds(allRefunds);
  const report = data.weeklyReports[normalizedStart];
  const loggedWeeklyTakings = report?.weeklyTakings ?? null;
  const totalTakings =
    loggedWeeklyTakings !== null ? loggedWeeklyTakings : recorded.length > 0 ? totalGross : null;
  const totalPayrollCost = report?.totalPayrollCost ?? null;
  const labourCostPct =
    totalPayrollCost !== null && totalTakings !== null && totalTakings > 0
      ? (totalPayrollCost / totalTakings) * 100
      : null;
  const expectedCashTotal = expectedCount > 0 ? expectedSum : null;
  const actualCashTotal = actualCount > 0 ? actualSum : null;

  return {
    weekStart: normalizedStart,
    days,
    recordedDays: recorded.length,
    missingDays: days.filter((day) => day.entry === null).map((day) => day.date),
    totalGross,
    loggedWeeklyTakings,
    totalTakings,
    incomplete: report?.incomplete === true,
    g4sCollection: report?.g4sCollection ?? null,
    totalPayrollCost,
    labourCostPct,
    totalTransactions,
    totalRefunds: refunds.total,
    refunds,
    totalLaborHours: hasLaborHours ? totalLaborHours : null,
    averageOrderValue: totalTransactions > 0 ? totalGross / totalTransactions : null,
    salesPerLaborHour:
      hasLaborHours && totalLaborHours > 0 ? laborGross / totalLaborHours : null,
    bestDay,
    expectedCashTotal,
    actualCashTotal,
    cashVarianceTotal:
      expectedCashTotal !== null && actualCashTotal !== null
        ? actualCashTotal - expectedCashTotal
        : null,
    totalPostOfficeDeposits: poCount > 0 ? poSum : null,
  };
}

export interface TakingsWindow {
  /** Average weekly takings over the weeks in the window that have data */
  average: number | null;
  /** Number of weeks in the window with a recorded total */
  weeksCount: number;
  /** Window size (4 or 13) */
  window: number;
  /** current week's takings minus the average */
  diff: number | null;
  /** percentage difference versus the average (null when the average is 0) */
  pct: number | null;
}

export interface TakingsComparison {
  current: number | null;
  lastWeek: {
    total: number | null;
    diff: number | null;
    pct: number | null;
  };
  last4Weeks: TakingsWindow;
  last13Weeks: TakingsWindow;
}

function diffAndPercent(
  current: number | null,
  baseline: number | null,
): { diff: number | null; pct: number | null } {
  if (current === null || baseline === null) return { diff: null, pct: null };
  const diff = current - baseline;
  const pct = baseline === 0 ? null : (diff / Math.abs(baseline)) * 100;
  return { diff, pct };
}

/**
 * Weekly takings comparisons for the selected week:
 * - last week
 * - average of the last 4 weeks, including this week
 * - average of the last 13 weeks, including this week
 * Only weeks with a recorded total (logged weekly takings or daily takings) count.
 */
export function compareTakings(data: AppData, weekStart: string): TakingsComparison {
  const start = startOfWeek(weekStart, data.settings.weekStartsOn);
  const totals: Array<number | null> = Array.from({ length: 13 }, (_, index) =>
    weekEffectiveTakings(data, addDays(start, -7 * index)),
  );
  const current = totals[0];

  const windowStats = (window: number): TakingsWindow => {
    const values = totals.slice(0, window).filter((value): value is number => value !== null);
    const average =
      values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    const { diff, pct } = diffAndPercent(current, average);
    return { average, weeksCount: values.length, window, diff, pct };
  };

  const lastWeekDiff = diffAndPercent(current, totals[1]);

  return {
    current,
    lastWeek: { total: totals[1], ...lastWeekDiff },
    last4Weeks: windowStats(4),
    last13Weeks: windowStats(13),
  };
}

export { REFUND_TYPES };
