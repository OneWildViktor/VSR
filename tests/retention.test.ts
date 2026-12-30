import { describe, expect, it } from 'vitest';
import {
  collectExpiredAttachmentIds,
  EXPIRED_ATTACHMENT_MESSAGE,
  imageRetentionCutoff,
  IMAGE_RETENTION_WEEKS,
  isAttachmentExpired,
} from '../src/retention';
import { emptyData, emptyWeeklyReport } from '../src/store';
import { entry, platformRefund, storeRefund } from './helpers';

describe('14-week automatic attachment retention', () => {
  const today = '2026-12-30';

  it('uses a 14-week (98-day) cutoff and the expected message', () => {
    expect(IMAGE_RETENTION_WEEKS).toBe(14);
    expect(imageRetentionCutoff(today)).toBe('2026-09-23');
    expect(isAttachmentExpired('2026-09-22', today)).toBe(true);
    expect(isAttachmentExpired('2026-09-23', today)).toBe(false);
    expect(isAttachmentExpired('2026-12-30', today)).toBe(false);
    expect(EXPIRED_ATTACHMENT_MESSAGE).toBe(
      'Attachments 14 weeks or older are always deleted.',
    );
  });

  it('finds old images while keeping images still used by newer attachments', () => {
    const data = emptyData();
    data.entries['2026-09-22'] = entry('2026-09-22', {
      grossSales: 1200,
      transactions: 30,
      notes: 'Old notes kept',
      refunds: [
        storeRefund('old-store', 20, 'Old till event', ['old-store-img', 'shared-img'], 'TT-1'),
        platformRefund('old-platform', 'deliveroo', 15, 'not-disputed', 'D-1', ['old-platform-img']),
      ],
    });
    data.entries['2026-09-23'] = entry('2026-09-23', {
      grossSales: 900,
      transactions: 20,
      refunds: [
        storeRefund('recent-store', 10, 'Recent till event', ['recent-img', 'shared-img'], 'TT-2'),
      ],
    });
    data.weeklyReports['2026-09-14'] = emptyWeeklyReport({
      g4sCollection: { date: '2026-09-17', amount: 800, receiptId: 'old-g4s-img' },
    });
    data.weeklyReports['2026-09-21'] = emptyWeeklyReport({
      g4sCollection: { date: '2026-09-24', amount: 850, receiptId: 'recent-g4s-img' },
    });

    expect(collectExpiredAttachmentIds(data, today).sort()).toEqual([
      'old-g4s-img',
      'old-platform-img',
      'old-store-img',
    ]);
  });
});
