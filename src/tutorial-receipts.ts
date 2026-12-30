import { TUTORIAL_RECEIPT_IDS } from './tutorial-constants';
import type { ReceiptRecord } from './types';
import receiptMonStore from './assets/tutorial/receipt-mon-store.jpg?inline';
import receiptWedStore from './assets/tutorial/receipt-wed-store.jpg?inline';
import attachmentDeliveroo from './assets/tutorial/attachment-deliveroo.jpg?inline';
import attachmentUbereats from './assets/tutorial/attachment-ubereats.jpg?inline';
import attachmentJusteat from './assets/tutorial/attachment-justeat.jpg?inline';
import g4sCourierReceipt from './assets/tutorial/g4s-courier-receipt.jpg?inline';

const STATIC_TUTORIAL_RECEIPTS: Record<string, ReceiptRecord> = {
  [TUTORIAL_RECEIPT_IDS.monStore]: {
    id: TUTORIAL_RECEIPT_IDS.monStore,
    dataUrl: receiptMonStore,
    name: 'till-receipt-tt-1042.jpg',
    createdAt: '2026-12-28T16:05:00.000Z',
  },
  [TUTORIAL_RECEIPT_IDS.monDeliveroo]: {
    id: TUTORIAL_RECEIPT_IDS.monDeliveroo,
    dataUrl: attachmentDeliveroo,
    name: 'deliveroo-order-88213.jpg',
    createdAt: '2026-12-28T18:20:00.000Z',
  },
  [TUTORIAL_RECEIPT_IDS.wedStore]: {
    id: TUTORIAL_RECEIPT_IDS.wedStore,
    dataUrl: receiptWedStore,
    name: 'till-receipt-tt-1047.jpg',
    createdAt: '2026-12-30T17:35:00.000Z',
  },
  [TUTORIAL_RECEIPT_IDS.wedUbereats]: {
    id: TUTORIAL_RECEIPT_IDS.wedUbereats,
    dataUrl: attachmentUbereats,
    name: 'ubereats-order-ue-4471.jpg',
    createdAt: '2026-12-30T19:10:00.000Z',
  },
  [TUTORIAL_RECEIPT_IDS.thuJusteat]: {
    id: TUTORIAL_RECEIPT_IDS.thuJusteat,
    dataUrl: attachmentJusteat,
    name: 'just-eat-order-je-20931.jpg',
    createdAt: '2026-12-31T15:45:00.000Z',
  },
  [TUTORIAL_RECEIPT_IDS.g4sCourier]: {
    id: TUTORIAL_RECEIPT_IDS.g4sCourier,
    dataUrl: g4sCourierReceipt,
    name: 'g4s-courier-receipt.jpg',
    createdAt: '2026-12-31T17:10:00.000Z',
  },
};

const TUTORIAL_RECEIPTS = new Map<string, ReceiptRecord>(
  Object.entries(STATIC_TUTORIAL_RECEIPTS),
);

export function getTutorialReceipt(id: string): ReceiptRecord | undefined {
  return TUTORIAL_RECEIPTS.get(id);
}

export function getTutorialReceipts(ids: string[]): Map<string, ReceiptRecord> {
  const map = new Map<string, ReceiptRecord>();
  for (const id of new Set(ids)) {
    const record = TUTORIAL_RECEIPTS.get(id);
    if (record) map.set(id, record);
  }
  return map;
}

export function putTutorialReceipt(record: ReceiptRecord): void {
  TUTORIAL_RECEIPTS.set(record.id, record);
}

export function deleteTutorialReceipts(ids: string[]): void {
  for (const id of ids) TUTORIAL_RECEIPTS.delete(id);
}
