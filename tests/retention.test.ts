import { describe, expect, it } from 'vitest';
import {
  collectOldImageReceiptIds,
  imageRetentionCutoff,
  removeOldImageReferences,
} from '../src/retention';
import { collectReceiptIds, emptyData, emptyWeeklyReport } from '../src/store';
import { entry, platformRefund, storeRefund } from './helpers';

describe('13-week image retention', () => {
  const today = '2026-12-30';

  it('uses a 91-day cutoff', () => {
    expect(imageRetentionCutoff(today)).toBe('2026-09-30');
  });

  it('removes old receipt references but keeps data and images still used by newer entries', () => {
    const data = emptyData();
    data.entries['2026-09-29'] = entry('2026-09-29', {
      grossSales: 1200,
      transactions: 30,
      notes: 'Old notes kept',
      refunds: [
        storeRefund('old-store', 20, 'Old till event', ['old-store-img', 'shared-img'], 'TT-1'),
        platformRefund('old-platform', 'deliveroo', 15, 'not-disputed', 'D-1', ['old-platform-img']),
      ],
    });
    data.entries['2026-09-30'] = entry('2026-09-30', {
      grossSales: 900,
      transactions: 20,
      refunds: [
        storeRefund('recent-store', 10, 'Recent till event', ['recent-img', 'shared-img'], 'TT-2'),
      ],
    });
    data.weeklyReports['2026-09-21'] = emptyWeeklyReport({
      g4sCollection: { date: '2026-09-24', amount: 800, receiptId: 'old-g4s-img' },
    });
    data.weeklyReports['2026-09-28'] = emptyWeeklyReport({
      g4sCollection: { date: '2026-09-30', amount: 850, receiptId: 'recent-g4s-img' },
    });

    expect(collectOldImageReceiptIds(data, today).sort()).toEqual([
      'old-g4s-img',
      'old-platform-img',
      'old-store-img',
      'shared-img',
    ]);

    const removed = removeOldImageReferences(data, today).sort();
    expect(removed).toEqual(['old-g4s-img', 'old-platform-img', 'old-store-img']);

    const oldStoreRefund = data.entries['2026-09-29'].refunds[0];
    expect(oldStoreRefund.type === 'store' ? oldStoreRefund.receiptIds : []).toEqual([]);
    const oldPlatformRefund = data.entries['2026-09-29'].refunds[1];
    expect(oldPlatformRefund.type === 'deliveroo' ? oldPlatformRefund.attachmentIds : []).toEqual([]);
    expect(data.entries['2026-09-29'].grossSales).toBe(1200);
    expect(data.entries['2026-09-29'].notes).toBe('Old notes kept');
    expect(data.weeklyReports['2026-09-21'].g4sCollection).toEqual({
      date: '2026-09-24',
      amount: 800,
      receiptId: null,
    });

    const recentStoreRefund = data.entries['2026-09-30'].refunds[0];
    expect(recentStoreRefund.type === 'store' ? recentStoreRefund.receiptIds : []).toEqual([
      'recent-img',
      'shared-img',
    ]);
    expect(data.weeklyReports['2026-09-28'].g4sCollection?.receiptId).toBe('recent-g4s-img');
    expect([...collectReceiptIds(data)].sort()).toEqual([
      'recent-g4s-img',
      'recent-img',
      'shared-img',
    ]);
  });
});
