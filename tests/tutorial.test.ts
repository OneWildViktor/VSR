import { describe, expect, it } from 'vitest';
import { shouldShowSetupWizard } from '../src/setup-wizard';
import {
  TUTORIAL_SETUP_VALUES,
  tutorialMissingDate,
} from '../src/tutorial-mode';
import { createTutorialData } from '../src/tutorial';
import { TUTORIAL_RECEIPT_IDS, TUTORIAL_SUNDAY_TAKINGS } from '../src/tutorial-constants';
import { amountTypingSequence } from '../src/tutorial-flow';
import {
  deleteTutorialReceipts,
  getTutorialReceipts,
  putTutorialReceipt,
} from '../src/tutorial-receipts';

describe('tutorial mode', () => {
  it('fills sample data for the current client week', () => {
    const data = createTutorialData(new Date(2026, 11, 30));
    expect(shouldShowSetupWizard(data.settings)).toBe(true);
    const weekDates = [
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ];
    expect(Object.keys(data.entries)).toEqual(expect.arrayContaining(weekDates));
    for (const item of Object.values(data.entries)) {
      expect(item.postOfficeDeposit).toBeNull();
    }
    expect(data.entries['2026-12-28'].grossSales).toBe(4820.5);
    for (const date of weekDates.slice(0, 6)) {
      expect(data.entries[date].grossSales).toBeGreaterThan(0);
      expect(data.entries[date].needsInfo).toBe(false);
    }
    expect(data.entries['2027-01-03'].grossSales).toBe(0);
    expect(data.entries['2027-01-03'].needsInfo).toBe(true);
    expect(data.entries['2027-01-03'].transactions).toBeGreaterThan(0);
    expect(Object.keys(data.weeklyReports)).toContain('2026-12-28');
    expect(Object.keys(data.weeklyReports)).toContain('2026-12-14');
    expect(data.weeklyReports['2026-12-28'].weeklyTakings).toBeNull();
    expect(data.weeklyReports['2026-12-28'].g4sCollection?.date).toBe('2026-12-31');
    expect(data.weeklyReports['2026-12-28'].g4sCollection?.receiptId).toBeNull();
    expect(data.weeklyReports['2026-12-28'].commentary).toContain('courier receipt photo');
    expect(data.weeklyReports['2026-12-28'].commentary).not.toContain('G4S');
    expect(data.weeklyReports['2026-12-28'].sickness[0].date).toBe('2026-12-29');
    const storeRefund = data.entries['2026-12-28'].refunds.find(
      (refund) => refund.type === 'store',
    );
    expect(storeRefund?.type === 'store' ? storeRefund.receiptIds : []).toEqual([
      TUTORIAL_RECEIPT_IDS.monStore,
    ]);
    const platformRefund = data.entries['2026-12-30'].refunds.find(
      (refund) => refund.type === 'ubereats',
    );
    const platformAttachmentIds =
      platformRefund && platformRefund.type !== 'store' ? platformRefund.attachmentIds : [];
    expect(platformAttachmentIds).toEqual([TUTORIAL_RECEIPT_IDS.wedUbereats]);
    const refundAttachmentIds = Object.values(data.entries).flatMap((item) =>
      item.refunds.flatMap((refund) =>
        refund.type === 'store' ? refund.receiptIds : refund.attachmentIds,
      ),
    );
    expect(refundAttachmentIds).toHaveLength(5);
    expect(getTutorialReceipts(refundAttachmentIds).size).toBe(5);
    const receiptIds = Object.keys(TUTORIAL_RECEIPT_IDS).map(
      (key) => TUTORIAL_RECEIPT_IDS[key as keyof typeof TUTORIAL_RECEIPT_IDS],
    );
    const receipts = getTutorialReceipts(receiptIds);
    expect(receipts.size).toBe(6);
    for (const id of receiptIds) {
      expect(receipts.get(id)?.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true);
    }
  });

  it('keeps tutorial receipt edits in memory', () => {
    const record = {
      id: 'tutorial-temp-receipt',
      dataUrl: 'data:image/jpeg;base64,AA==',
      name: 'temp.jpg',
      createdAt: '2026-12-30T12:00:00.000Z',
    };
    putTutorialReceipt(record);
    expect(getTutorialReceipts([record.id]).get(record.id)).toEqual(record);
    deleteTutorialReceipts([record.id]);
    expect(getTutorialReceipts([record.id]).size).toBe(0);
  });

  it('uses the tutorial onboarding values', () => {
    expect(TUTORIAL_SETUP_VALUES.storeName).toBe('Riverside Books & Coffee');
    expect(TUTORIAL_SETUP_VALUES.managerName).toBe('Vikram Patel');
    expect(TUTORIAL_SETUP_VALUES.pdfPassword).toBe('1234');
    expect(TUTORIAL_SETUP_VALUES.g4sEnabled).toBe(true);
  });

  it('targets the missing Sunday entry and types its takings', () => {
    expect(tutorialMissingDate(new Date(2026, 11, 30))).toBe('2027-01-03');
    const data = createTutorialData(new Date(2026, 11, 30));
    const sunday = data.entries[tutorialMissingDate(new Date(2026, 11, 30))];
    expect(sunday.needsInfo).toBe(true);
    expect(sunday.grossSales).toBe(0);
    expect(amountTypingSequence(TUTORIAL_SUNDAY_TAKINGS)).toEqual([
      '4',
      '48',
      '486',
      '4860',
      '4860.5',
      '4860.50',
    ]);
  });
});
