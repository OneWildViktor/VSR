import { addDays, isValidISODate, todayISO } from './dates';
import { collectReceiptIds } from './store';
import type { AppData, Refund } from './types';

export const IMAGE_RETENTION_WEEKS = 13;
export const IMAGE_RETENTION_DAYS = IMAGE_RETENTION_WEEKS * 7;

export function imageRetentionCutoff(today = todayISO()): string {
  return addDays(today, -IMAGE_RETENTION_DAYS);
}

function refundImageIds(refund: Refund): string[] {
  return refund.type === 'store' ? refund.receiptIds : refund.attachmentIds;
}

function clearRefundImageIds(refund: Refund): string[] {
  const ids = refundImageIds(refund);
  if (refund.type === 'store') refund.receiptIds = [];
  else refund.attachmentIds = [];
  return ids;
}

function isOldEntryDate(date: string, cutoff: string): boolean {
  return isValidISODate(date) && date < cutoff;
}

/** Unique image ids attached to entries or G4S collections older than 13 weeks. */
export function collectOldImageReceiptIds(data: AppData, today = todayISO()): string[] {
  const cutoff = imageRetentionCutoff(today);
  const ids = new Set<string>();
  for (const entry of Object.values(data.entries)) {
    if (!isOldEntryDate(entry.date, cutoff)) continue;
    for (const refund of entry.refunds) {
      for (const id of refundImageIds(refund)) ids.add(id);
    }
  }
  for (const [weekStart, report] of Object.entries(data.weeklyReports)) {
    const collection = report.g4sCollection;
    if (!collection?.receiptId) continue;
    const date = isValidISODate(collection.date) ? collection.date : weekStart;
    if (isOldEntryDate(date, cutoff)) ids.add(collection.receiptId);
  }
  return [...ids];
}

/**
 * Remove image references from entries and G4S collections older than 13 weeks.
 * Data, totals and narrative content are retained. Returns receipt ids that are
 * no longer referenced anywhere and can be deleted from image storage.
 */
export function removeOldImageReferences(data: AppData, today = todayISO()): string[] {
  const cutoff = imageRetentionCutoff(today);
  const removed = new Set<string>();
  for (const entry of Object.values(data.entries)) {
    if (!isOldEntryDate(entry.date, cutoff)) continue;
    for (const refund of entry.refunds) {
      for (const id of clearRefundImageIds(refund)) removed.add(id);
    }
  }
  for (const [weekStart, report] of Object.entries(data.weeklyReports)) {
    const collection = report.g4sCollection;
    if (!collection?.receiptId) continue;
    const date = isValidISODate(collection.date) ? collection.date : weekStart;
    if (!isOldEntryDate(date, cutoff)) continue;
    removed.add(collection.receiptId);
    collection.receiptId = null;
  }
  const stillReferenced = collectReceiptIds(data);
  return [...removed].filter((id) => !stillReferenced.has(id));
}
