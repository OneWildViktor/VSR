import { describe, expect, it } from 'vitest';
import {
  compareTakings,
  countRecordedWeeks,
  entryMetrics,
  missingCashReconciliationDates,
  summarizeRefunds,
  summarizeWeek,
  totalRefundAmount,
  weekEffectiveTakings,
} from '../src/metrics';
import { emptyData } from '../src/store';
import { entry, platformRefund, sampleData, storeRefund } from './helpers';
import type { AppData } from '../src/types';

function weekData(entries: ReturnType<typeof entry>[]): AppData {
  const data = emptyData();
  for (const e of entries) data.entries[e.date] = e;
  return data;
}

describe('entry metrics', () => {
  it('uses gross sales for AOV and sales per labour hour — refunds are not subtracted', () => {
    const e = entry('2026-12-23', {
      grossSales: 6120.8,
      refunds: [
        storeRefund('r1', 65, 'Wrong edition', 'rcpt-1'),
        platformRefund('r2', 'ubereats', 22, 'disputed'),
      ],
      transactions: 231,
      laborHours: 66,
    });
    const m = entryMetrics(e);
    expect(m.grossSales).toBeCloseTo(6120.8);
    expect(m.totalRefunds).toBe(87);
    // AOV = gross sales / transactions (refunds ignored), not (gross - refunds) / transactions.
    expect(m.averageOrderValue).toBeCloseTo(6120.8 / 231);
    expect(m.salesPerLaborHour).toBeCloseTo(6120.8 / 66);
  });

  it('returns null for ratios that cannot be computed', () => {
    const closed = entryMetrics(entry('2026-12-25', { grossSales: 0, transactions: 0, laborHours: 0 }));
    expect(closed.grossSales).toBe(0);
    expect(closed.totalRefunds).toBe(0);
    expect(closed.averageOrderValue).toBeNull();
    expect(closed.salesPerLaborHour).toBeNull();

    const partial = entryMetrics(entry('2026-12-25', { grossSales: 500, transactions: 10 }));
    expect(partial.averageOrderValue).toBe(50);
    expect(partial.salesPerLaborHour).toBeNull();

    const zeroHours = entryMetrics(entry('2026-12-25', { grossSales: 500, transactions: 10, laborHours: 0 }));
    expect(zeroHours.salesPerLaborHour).toBeNull();
  });
});

describe('refund summary', () => {
  it('totals refunds by type and platform status', () => {
    const s = summarizeRefunds([
      storeRefund('a', 45, 'Damaged', 'rcpt-1'),
      platformRefund('b', 'deliveroo', 18.5, 'not-disputed'),
      platformRefund('c', 'ubereats', 22, 'disputed'),
      platformRefund('d', 'justeat', 14.25, 'dispute-won'),
      platformRefund('f', 'justeat', 9.5, 'dispute-lost'),
      platformRefund('g', 'deliveroo', 4.25, 'unable-to-dispute'),
      storeRefund('e', 65, 'Wrong item', 'rcpt-2'),
    ]);
    expect(s.count).toBe(6);
    expect(s.total).toBeCloseTo(164.25);
    expect(s.byType.store).toEqual({ count: 2, total: 110 });
    expect(s.byType.deliveroo).toEqual({ count: 2, total: 22.75 });
    expect(s.byType.ubereats).toEqual({ count: 1, total: 22 });
    expect(s.byType.justeat).toEqual({ count: 1, total: 9.5 });
    expect(s.byStatus['not-disputed']).toEqual({ count: 1, total: 18.5 });
    expect(s.byStatus.disputed).toEqual({ count: 1, total: 22 });
    expect(s.byStatus['dispute-won']).toEqual({ count: 1, total: 14.25 });
    expect(s.byStatus['dispute-lost']).toEqual({ count: 1, total: 9.5 });
    expect(s.byStatus['unable-to-dispute']).toEqual({ count: 1, total: 4.25 });
  });

  it('counts only refund-marked till events and qualifying platform statuses', () => {
    const refunds = [
      storeRefund('r1', 10, 'Refund', 'rcpt', '', ['refund']),
      storeRefund('r2', 20, 'Cancelled', 'rcpt', '', ['cancelled']),
      storeRefund('r3', 30, 'Failed', 'rcpt', '', ['failed']),
      storeRefund('r4', 40, 'Unpaid', 'rcpt', '', ['unpaid']),
      storeRefund('r5', 5, 'Refund and cancelled', 'rcpt', '', ['refund', 'cancelled']),
      platformRefund('p1', 'deliveroo', 11, 'not-disputed'),
      platformRefund('p2', 'deliveroo', 12, 'dispute-won'),
      platformRefund('p3', 'ubereats', 13, 'dispute-lost'),
      platformRefund('p4', 'justeat', 14, 'unable-to-dispute'),
      platformRefund('p5', 'justeat', 15, 'disputed'),
    ];
    const s = summarizeRefunds(refunds);
    expect(s.count).toBe(6);
    expect(s.total).toBe(68);
    expect(s.byType.store).toEqual({ count: 2, total: 15 });
    expect(s.byType.deliveroo).toEqual({ count: 1, total: 11 });
    expect(s.byType.ubereats).toEqual({ count: 1, total: 13 });
    expect(s.byType.justeat).toEqual({ count: 2, total: 29 });
    expect(s.byStatus['dispute-won']).toEqual({ count: 1, total: 12 });
    expect(totalRefundAmount(refunds)).toBe(68);
  });

  it('handles an empty list', () => {
    const s = summarizeRefunds([]);
    expect(s.count).toBe(0);
    expect(s.total).toBe(0);
    expect(s.byType.store).toEqual({ count: 0, total: 0 });
    expect(s.byStatus).toEqual({
      disputed: { count: 0, total: 0 },
      'dispute-won': { count: 0, total: 0 },
      'dispute-lost': { count: 0, total: 0 },
      'not-disputed': { count: 0, total: 0 },
      'unable-to-dispute': { count: 0, total: 0 },
    });
    expect(totalRefundAmount([])).toBe(0);
  });
});

describe('weekly summary', () => {
  it('aggregates the sample week using gross sales', () => {
    const s = summarizeWeek(sampleData(), '2026-12-21');
    expect(s.weekStart).toBe('2026-12-21');
    expect(s.recordedDays).toBe(5);
    expect(s.missingDays).toEqual(['2026-12-26', '2026-12-27']);
    expect(s.totalGross).toBeCloseTo(20231.55);
    expect(s.loggedWeeklyTakings).toBeCloseTo(20231.55);
    expect(s.totalTakings).toBeCloseTo(20231.55);
    expect(s.incomplete).toBe(false);
    expect(s.g4sCollection).toEqual({ date: '2026-12-24', amount: 1450, receiptId: 'g4s-sample-1' });
    expect(s.totalPayrollCost).toBeCloseTo(4855.57);
    expect(s.labourCostPct).toBeCloseTo((4855.57 / 20231.55) * 100);
    {
      const missingPayroll = sampleData();
      missingPayroll.weeklyReports['2026-12-21'].totalPayrollCost = null;
      expect(summarizeWeek(missingPayroll, '2026-12-21').labourCostPct).toBeNull();
      const zeroTakings = sampleData();
      zeroTakings.weeklyReports['2026-12-21'].weeklyTakings = 0;
      expect(summarizeWeek(zeroTakings, '2026-12-21').labourCostPct).toBeNull();
      const noTakings = sampleData();
      noTakings.weeklyReports['2026-12-21'].weeklyTakings = null;
      for (const date of ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25']) {
        delete noTakings.entries[date];
      }
      expect(summarizeWeek(noTakings, '2026-12-21').labourCostPct).toBeNull();
    }
    expect(s.expectedCashTotal).toBeCloseTo(1950);
    expect(s.actualCashTotal).toBeCloseTo(1952.5);
    expect(s.cashVarianceTotal).toBeCloseTo(2.5);
    expect(s.totalPostOfficeDeposits).toBe(700);
    expect(s.totalTransactions).toBe(773);
    expect(s.totalRefunds).toBeCloseTo(150.5);
    expect(s.refunds.byType.store).toEqual({ count: 2, total: 110 });
    expect(s.refunds.byType.deliveroo).toEqual({ count: 1, total: 18.5 });
    expect(s.refunds.byType.ubereats).toEqual({ count: 1, total: 22 });
    expect(s.refunds.byType.justeat).toEqual({ count: 0, total: 0 });
    expect(s.refunds.byStatus.disputed).toEqual({ count: 1, total: 22 });
    expect(s.refunds.byStatus['dispute-won']).toEqual({ count: 1, total: 14.25 });
    expect(s.refunds.byStatus['dispute-lost']).toEqual({ count: 0, total: 0 });
    expect(s.refunds.byStatus['not-disputed']).toEqual({ count: 1, total: 18.5 });
    expect(s.refunds.byStatus['unable-to-dispute']).toEqual({ count: 0, total: 0 });
    expect(s.totalLaborHours).toBe(250.5);
    // Average order value = gross sales / transactions; refunds are not deducted.
    expect(s.averageOrderValue).toBeCloseTo(20231.55 / 773);
    expect(s.salesPerLaborHour).toBeCloseTo(20231.55 / 250.5);
    expect(s.bestDay).toEqual({ date: '2026-12-23', grossSales: 6120.8 });
    expect(s.days).toHaveLength(7);
    expect(s.days[0].entry?.grossSales).toBe(4820.5);
    expect(s.days[0].entry?.refunds).toHaveLength(2);
    expect(s.days[5].entry).toBeNull();
  });

  it('normalises the week start to the configured first day', () => {
    const data = sampleData();
    // Wednesday 23 Dec belongs to the week starting Monday 21 Dec.
    const s = summarizeWeek(data, '2026-12-23');
    expect(s.weekStart).toBe('2026-12-21');
    expect(s.recordedDays).toBe(5);

    data.settings.weekStartsOn = 0; // Sunday
    const sundayStart = summarizeWeek(data, '2026-12-23');
    expect(sundayStart.weekStart).toBe('2026-12-20');
    // Sunday 20 Dec (from the previous week's data) now joins Mon 21 – Fri 25.
    expect(sundayStart.recordedDays).toBe(6);
    expect(sundayStart.days[0].date).toBe('2026-12-20');
    expect(sundayStart.totalGross).toBeCloseTo(20231.55 + 5420);
  });

  it('returns an empty summary for a week with no entries', () => {
    const s = summarizeWeek(sampleData(), '2027-01-04');
    expect(s.recordedDays).toBe(0);
    expect(s.missingDays).toHaveLength(7);
    expect(s.totalGross).toBe(0);
    expect(s.totalTakings).toBeNull();
    expect(s.loggedWeeklyTakings).toBeNull();
    expect(s.expectedCashTotal).toBeNull();
    expect(s.cashVarianceTotal).toBeNull();
    expect(s.totalTransactions).toBe(0);
    expect(s.totalRefunds).toBe(0);
    expect(s.totalLaborHours).toBeNull();
    expect(s.averageOrderValue).toBeNull();
    expect(s.salesPerLaborHour).toBeNull();
    expect(s.bestDay).toBeNull();
  });

  it('excludes entries missing labour hours from sales per labour hour', () => {
    const data = weekData([
      entry('2026-12-21', {
        grossSales: 1000,
        transactions: 50,
        laborHours: 10,
        refunds: [storeRefund('r1', 80, 'Damaged', 'rcpt-1')],
      }),
      entry('2026-12-22', { grossSales: 500, transactions: 30, laborHours: null }),
      entry('2026-12-23', { grossSales: 800, transactions: 20, laborHours: 20 }),
    ]);
    const s = summarizeWeek(data, '2026-12-21');
    expect(s.recordedDays).toBe(3);
    expect(s.totalGross).toBe(2300);
    expect(s.totalTransactions).toBe(100);
    expect(s.totalRefunds).toBe(80);
    // Refunds do not reduce gross sales, AOV or sales per labour hour.
    expect(s.averageOrderValue).toBeCloseTo(2300 / 100);
    expect(s.totalLaborHours).toBe(30);
    expect(s.salesPerLaborHour).toBeCloseTo((1000 + 800) / 30);
  });

  it('picks the earliest day when two days tie for best', () => {
    const data = weekData([
      entry('2026-12-22', { grossSales: 900, transactions: 10 }),
      entry('2026-12-21', { grossSales: 900, transactions: 10, refunds: [storeRefund('r1', 100, 'Damaged', 'rcpt-1')] }),
    ]);
    const s = summarizeWeek(data, '2026-12-21');
    expect(s.bestDay).toEqual({ date: '2026-12-21', grossSales: 900 });
  });
});

describe('weekly takings, incomplete weeks and comparisons', () => {
  it('uses the logged total weekly takings over the daily takings sum', () => {
    const data = weekData([entry('2026-12-21', { grossSales: 1000, transactions: 10 })]);
    data.weeklyReports['2026-12-21'] = {
      ...data.weeklyReports['2026-12-21'],
      reasons: '',
      highlights: '',
      roadworks: '',
      sickness: [],
      sicknessLegacy: '',
      incidences: [],
      staff: [],
      requests: [],
      maintenance: [],
      commentary: '',
      weeklyTakings: 1200,
      totalPayrollCost: null,
      incomplete: false,
      g4sCollection: null,
    };
    const s = summarizeWeek(data, '2026-12-21');
    expect(s.totalGross).toBe(1000);
    expect(s.loggedWeeklyTakings).toBe(1200);
    expect(s.totalTakings).toBe(1200);
    expect(weekEffectiveTakings(data, '2026-12-21')).toBe(1200);
  });

  it('falls back to the sum of daily takings when no weekly total was logged', () => {
    const data = weekData([
      entry('2026-12-21', { grossSales: 400, transactions: 4 }),
      entry('2026-12-22', { grossSales: 600, transactions: 6 }),
    ]);
    expect(weekEffectiveTakings(data, '2026-12-21')).toBe(1000);
    expect(weekEffectiveTakings(data, '2026-11-30')).toBeNull();
  });

  it('treats incomplete weeks with only a total as valid weeks for comparisons', () => {
    const data = sampleData();
    const incomplete = summarizeWeek(data, '2026-12-07');
    expect(incomplete.recordedDays).toBe(0);
    expect(incomplete.totalTakings).toBe(21500);
    expect(incomplete.incomplete).toBe(true);
    expect(incomplete.bestDay).toBeNull();
    expect(incomplete.averageOrderValue).toBeNull();

    // previous week (12-14) is built from daily entries -> 37,330
    const previous = summarizeWeek(data, '2026-12-14');
    expect(previous.totalTakings).toBe(37330);
  });

  it('compares the current week to last week and the 4-week and 13-week averages including this week', () => {
    const data = sampleData();
    const c = compareTakings(data, '2026-12-21');
    expect(c.current).toBeCloseTo(20231.55);

    expect(c.lastWeek.total).toBeCloseTo(37330);
    expect(c.lastWeek.diff).toBeCloseTo(20231.55 - 37330);
    expect(c.lastWeek.pct).toBeCloseTo(((20231.55 - 37330) / 37330) * 100);

    const last4 = [20231.55, 37330, 21500, 20800];
    const avg4 = last4.reduce((a, b) => a + b, 0) / 4;
    expect(c.last4Weeks.weeksCount).toBe(4);
    expect(c.last4Weeks.window).toBe(4);
    expect(c.last4Weeks.average).toBeCloseTo(avg4);
    expect(c.last4Weeks.diff).toBeCloseTo(20231.55 - avg4);
    expect(c.last4Weeks.pct).toBeCloseTo(((20231.55 - avg4) / avg4) * 100);

    const last13 = [20231.55, 37330, 21500, 20800, 21000, 22000, 20500, 23000, 24000, 22500, 21800, 20000, 19000];
    const avg13 = last13.reduce((a, b) => a + b, 0) / 13;
    expect(c.last13Weeks.weeksCount).toBe(13);
    expect(c.last13Weeks.window).toBe(13);
    expect(c.last13Weeks.average).toBeCloseTo(avg13);
    expect(c.last13Weeks.diff).toBeCloseTo(20231.55 - avg13);
    expect(c.last13Weeks.pct).toBeCloseTo(((20231.55 - avg13) / avg13) * 100);
  });

  it('averages only over weeks with a recorded total and counts them', () => {
    const data = sampleData();
    // Remove some history: 12-07, 11-30 and everything before 11-23
    delete data.weeklyReports['2026-12-07'];
    delete data.weeklyReports['2026-11-30'];
    const c4 = compareTakings(data, '2026-12-21');
    expect(c4.last4Weeks.weeksCount).toBe(2);
    const avg2 = (20231.55 + 37330) / 2;
    expect(c4.last4Weeks.average).toBeCloseTo(avg2);
    expect(c4.last4Weeks.diff).toBeCloseTo(20231.55 - avg2);

    // For the 13-week window, 11 of the 13 weeks remain (2 incomplete weeks removed).
    expect(c4.last13Weeks.weeksCount).toBe(11);
  });

  it('computes comparisons for a historical/incomplete week using the totals around it', () => {
    const data = sampleData();
    const c = compareTakings(data, '2026-12-07');
    expect(c.current).toBe(21500);
    expect(c.lastWeek.total).toBe(20800);
    expect(c.lastWeek.diff).toBe(700);
    expect(c.last4Weeks.weeksCount).toBe(4);
    expect(c.last4Weeks.average).toBeCloseTo((21500 + 20800 + 21000 + 22000) / 4);
    expect(c.last13Weeks.weeksCount).toBe(11);
  });

  it('counts total recorded weeks across daily entries and total-only weeks', () => {
    const data = sampleData();
    expect(countRecordedWeeks(data)).toBe(13);

    delete data.weeklyReports['2026-12-07'];
    delete data.weeklyReports['2026-11-30'];
    data.weeklyReports['2026-09-14'] = {
      ...data.weeklyReports['2026-09-28'],
      weeklyTakings: 1234,
    };
    // 12-07 and 11-30 removed, but older 09-14 added: 13 - 2 + 1 = 12.
    expect(countRecordedWeeks(data)).toBe(12);
  });
});

describe('provisional report rule', () => {
  it('flags days with takings but missing expected or actual cash reconciliation', () => {
    const data = sampleData();
    expect(missingCashReconciliationDates(summarizeWeek(data, '2026-12-21'))).toEqual([]);

    data.entries['2026-12-22'].actualCash = null;
    data.entries['2026-12-23'].expectedCash = null;
    // Closed day with no takings does not trigger a provisional report.
    data.entries['2026-12-25'].actualCash = null;
    expect(missingCashReconciliationDates(summarizeWeek(data, '2026-12-21'))).toEqual([
      '2026-12-22',
      '2026-12-23',
    ]);

    expect(missingCashReconciliationDates(summarizeWeek(data, '2027-01-04'))).toEqual([]);
  });
});
