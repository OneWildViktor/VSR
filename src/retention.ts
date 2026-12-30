import { addDays, isValidISODate, todayISO } from './dates';
import type { AppData, Refund } from './types';

export const IMAGE_RETENTION_WEEKS = 14;
export const IMAGE_RETENTION_DAYS = IMAGE_RETENTION_WEEKS * 7;
export const EXPIRED_ATTACHMENT_MESSAGE =
  'Attachments 14 weeks or older are always deleted.';

export function imageRetentionCutoff(today = todayISO()): string {
  return addDays(today, -IMAGE_RETENTION_DAYS);
}

export function isAttachmentExpired(date: string, today = todayISO()): boolean {
  return isValidISODate(date) && date < imageRetentionCutoff(today);
}

function refundImageIds(refund: Refund): string[] {
  return refund.type === 'store' ? refund.receiptIds : refund.attachmentIds;
}

function collectImageIds(data: AppData, predicate: (date: string) => boolean): Set<string> {
  const ids = new Set<string>();
  for (const entry of Object.values(data.entries)) {
    if (!predicate(entry.date)) continue;
    for (const refund of entry.refunds) {
      for (const id of refundImageIds(refund)) ids.add(id);
    }
  }
  for (const [weekStart, report] of Object.entries(data.weeklyReports)) {
    const collection = report.g4sCollection;
    if (!collection?.receiptId) continue;
    const date = isValidISODate(collection.date) ? collection.date : weekStart;
    if (predicate(date)) ids.add(collection.receiptId);
  }
  return ids;
}

/**
 * Image ids attached only to entries or G4S collections that are at least
 * 14 weeks old. Images still used by a newer entry are kept.
 */
export function collectExpiredAttachmentIds(data: AppData, today = todayISO()): string[] {
  const cutoff = imageRetentionCutoff(today);
  const expired = collectImageIds(
    data,
    (date) => isValidISODate(date) && date < cutoff,
  );
  const active = collectImageIds(
    data,
    (date) => !isValidISODate(date) || date >= cutoff,
  );
  return [...expired].filter((id) => !active.has(id));
}
