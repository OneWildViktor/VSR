import { strFromU8, strToU8, zipSync } from 'fflate';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { describe, expect, it } from 'vitest';
import {
  BACKUP_APP_ID,
  BACKUP_VERSION,
  LEGACY_BACKUP_APP_ID,
  backupNeedsPassword,
  buildBackupArchive,
  parseBackupFile,
  tryParseEncryptedBackupWithPassword,
} from '../src/backup';
import {
  clampReportText,
  collectReceiptIds,
  countWeeklyReports,
  emptyData,
  emptyWeeklyReport,
  isWeeklyReportEmpty,
  LEGACY_STORAGE_KEY,
  normalizeData,
  REPORT_TEXT_MAX_LENGTH,
  roundMoney,
  STORAGE_KEY,
} from '../src/store';
import { sampleData, sampleReceipts } from './helpers';

function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

describe('data normalisation', () => {
  it('creates a clean version 2 empty shape', () => {
    const data = emptyData();
    expect(data).toEqual({
      version: 2,
      settings: {
        storeName: '',
        managerName: '',
        currency: 'GBP',
        weekStartsOn: 1,
        theme: 'light',
        pdfPassword: '',
        postOfficeEnabled: true,
        g4sEnabled: false,
      },
      entries: {},
      weeklyReports: {},
    });
    expect(STORAGE_KEY).toBe('viks-weekly-report:data:v2');
    expect(LEGACY_STORAGE_KEY).toBe('store-report:data:v1');
    expect(BACKUP_APP_ID).toBe('viks-weekly-report-tool');
    expect(LEGACY_BACKUP_APP_ID).toBe('store-report');
  });

  it('falls back to defaults for garbage input', () => {
    for (const raw of [null, undefined, 'oops', 42, [], { entries: 'nope' }]) {
      expect(normalizeData(raw)).toEqual(emptyData());
    }
  });

  it('sanitises settings and drops invalid entries', () => {
    const data = normalizeData({
      settings: {
        storeName: '  My Shop  ',
        managerName: 123,
        currency: 'gbp',
        weekStartsOn: 0,
        pdfPassword: 'secret',
      },
      entries: {
        '2026-12-21': {
          grossSales: 1200.555,
          transactions: 24.6,
          refunds: [],
          laborHours: 12,
          notes: 'Good day',
          updatedAt: '2026-12-21T20:00:00.000Z',
        },
        '2026-12-22': { grossSales: 900, transactions: 12, refunds: [], laborHours: -2 },
        '2026-12-23': { grossSales: -1, transactions: 3, refunds: [] },
        '2026-02-30': { grossSales: 100, transactions: 1, refunds: [] },
        'not-a-date': { grossSales: 100, transactions: 1, refunds: [] },
        '2026-12-24': { grossSales: '100', transactions: 1, refunds: [] },
        '2026-12-25': { grossSales: 300, transactions: 5, refunds: 'not-an-array' },
      },
      weeklyReports: {
        '2026-12-21': {
          reasons: 'Events',
          highlights: 'Book signing',
          roadworks: '',
          sickness: '',
          commentary: 'Good week',
          maintenance: [
            { id: 'm1', ticket: 'FM-1', details: 'Door' },
            { id: 'm2', ticket: 'FM-2', details: '   ' }, // partially filled: kept while editing
            { id: 'm3', ticket: '', details: '' }, // blank row: dropped
            'not-an-object',
          ],
        },
        'bad-key': { reasons: 'ignored' },
      },
    });

    expect(data.settings).toEqual({
      storeName: '  My Shop  ',
      managerName: '',
      currency: 'GBP',
      weekStartsOn: 0,
      theme: 'light',
      pdfPassword: 'secret',
      postOfficeEnabled: true,
      g4sEnabled: false,
    });
    expect(Object.keys(data.entries).sort()).toEqual(['2026-12-21', '2026-12-22', '2026-12-25']);
    expect(data.entries['2026-12-21']).toMatchObject({
      date: '2026-12-21',
      grossSales: 1200.56,
      transactions: 25,
      refunds: [],
      laborHours: 12,
      notes: 'Good day',
    });
    expect(data.entries['2026-12-22']).toMatchObject({
      grossSales: 900,
      transactions: 12,
      refunds: [],
      laborHours: null,
      notes: '',
    });
    // A non-array refunds value is treated as a version 1 numeric refund of 0 -> empty list.
    expect(data.entries['2026-12-25'].refunds).toEqual([]);

    expect(Object.keys(data.weeklyReports)).toEqual(['2026-12-21']);
    const report = data.weeklyReports['2026-12-21'];
    expect(report).toMatchObject({
      reasons: 'Events',
      highlights: 'Book signing',
      roadworks: '',
      sickness: [],
      sicknessLegacy: '',
      commentary: 'Good week',
    });
    expect(report.maintenance.map((item) => item.ticket)).toEqual(['FM-1', 'FM-2']);
  });

  it('limits weekly report narrative fields to 500 characters safely', () => {
    const longText = 'A'.repeat(700);
    expect(REPORT_TEXT_MAX_LENGTH).toBe(500);
    expect(clampReportText(longText)).toBe('A'.repeat(500));
    expect(clampReportText('Short note')).toBe('Short note');

    const data = normalizeData({
      entries: {
        '2026-12-21': {
          grossSales: 100,
          transactions: 2,
          refunds: [],
          notes: longText,
        },
      },
      weeklyReports: {
        '2026-12-21': {
          reasons: longText,
          highlights: longText,
          roadworks: longText,
          commentary: longText,
          sickness: [],
          sicknessLegacy: longText,
          maintenance: [{ id: 'm1', ticket: 'FM-1', details: longText }],
        },
      },
    });
    const report = data.weeklyReports['2026-12-21'];
    expect(report.reasons).toBe('A'.repeat(500));
    expect(report.highlights).toBe('A'.repeat(500));
    expect(report.roadworks).toBe('A'.repeat(500));
    expect(report.commentary).toBe('A'.repeat(500));
    // Other long text fields keep their own existing limits.
    expect(data.entries['2026-12-21'].notes).toBe(longText);
    expect(report.sicknessLegacy).toBe(longText);
    expect(report.maintenance[0].details).toBe(longText);

    const migrated = normalizeData({
      weeklyNotes: { '2026-12-21': longText },
    });
    expect(migrated.weeklyReports['2026-12-21'].commentary).toBe('A'.repeat(500));
  });

  it('normalises refunds and drops invalid ones', () => {
    const data = normalizeData({
      entries: {
        '2026-12-21': {
          grossSales: 1000,
          transactions: 10,
          refunds: [
            // valid legacy till refund with a single receiptId (migrated to receiptIds)
            {
              id: 'a',
              type: 'store',
              amount: 10.005,
              explanation: 'Damaged book',
              receiptId: 'rcpt-1',
              receiptName: 'r1.jpg',
            },
            // valid till refund with multiple receipt photos (duplicates/blanks cleaned up)
            {
              id: 'a2',
              type: 'store',
              amount: 6.5,
              explanation: 'Second photo',
              receiptIds: ['r-a', 'r-b', 'r-a', '', 7],
            },
            // till refund without any receipt is dropped
            { id: 'b', type: 'store', amount: 5, explanation: 'No picture', receiptId: '' },
            { id: 'b2', type: 'store', amount: 5, explanation: 'Empty array', receiptIds: [] },
            // platform refund: order number trimmed, attachments cleaned up, status defaults to disputed
            {
              id: 'c',
              type: 'deliveroo',
              amount: 12.5,
              orderNumber: ' 88213 ',
              explanation: 'Missing item',
              attachmentIds: ['att-1', 'att-1', '', 5, 'att-2'],
            },
            // unknown status defaults to disputed, missing order number stays empty for editing
            { id: 'd', type: 'ubereats', amount: 7, status: 'pending' },
            // legacy "refunded" status migrates to "not disputed"
            { id: 'e', type: 'justeat', amount: 3, status: 'refunded', orderNumber: 'JE-3' },
            // all current platform statuses are kept
            { id: 'e2', type: 'justeat', amount: 4, status: 'dispute-won', orderNumber: 'JE-4' },
            { id: 'e3', type: 'justeat', amount: 5, status: 'dispute-lost', orderNumber: 'JE-5' },
            { id: 'e4', type: 'justeat', amount: 6, status: 'not-disputed', orderNumber: 'JE-6' },
            { id: 'e5', type: 'justeat', amount: 7, status: 'unable-to-dispute', orderNumber: 'JE-7' },
            // invalid amounts/types are dropped
            { id: 'f', type: 'store', amount: 0, explanation: 'Zero', receiptId: 'x' },
            { id: 'g', type: 'justeat', amount: -4, status: 'disputed' },
            { id: 'h', type: 'other', amount: 4, status: 'disputed' },
            'nonsense',
          ],
        },
      },
    });
    const refunds = data.entries['2026-12-21'].refunds;
    expect(refunds).toHaveLength(9);
    expect(refunds[0]).toEqual({
      id: 'a',
      type: 'store',
      amount: 10.01,
      options: ['refund'],
      explanation: 'Damaged book',
      orderNumber: '',
      receiptIds: ['rcpt-1'],
    });
    expect(refunds[1]).toEqual({
      id: 'a2',
      type: 'store',
      amount: 6.5,
      options: ['refund'],
      explanation: 'Second photo',
      orderNumber: '',
      receiptIds: ['r-a', 'r-b'],
    });
    expect(refunds[2]).toEqual({
      id: 'c',
      type: 'deliveroo',
      amount: 12.5,
      status: 'disputed',
      orderNumber: '88213',
      explanation: 'Missing item',
      attachmentIds: ['att-1', 'att-2'],
    });
    expect(refunds[3]).toEqual({
      id: 'd',
      type: 'ubereats',
      amount: 7,
      status: 'disputed',
      orderNumber: '',
      explanation: '',
      attachmentIds: [],
    });
    expect(refunds[4]).toEqual({
      id: 'e',
      type: 'justeat',
      amount: 3,
      status: 'not-disputed',
      orderNumber: 'JE-3',
      explanation: '',
      attachmentIds: [],
    });
    expect(refunds[5]).toMatchObject({ id: 'e2', status: 'dispute-won', orderNumber: 'JE-4' });
    expect(refunds[6]).toMatchObject({ id: 'e3', status: 'dispute-lost', orderNumber: 'JE-5' });
    expect(refunds[7]).toMatchObject({ id: 'e4', status: 'not-disputed', orderNumber: 'JE-6' });
    expect(refunds[8]).toMatchObject({
      id: 'e5',
      status: 'unable-to-dispute',
      orderNumber: 'JE-7',
    });
    expect(data.entries['2026-12-21'].grossSales).toBe(1000);
  });

  it('normalises till event options and defaults legacy or empty options to Refund', () => {
    const data = normalizeData({
      entries: {
        '2026-12-21': {
          grossSales: 100,
          transactions: 2,
          refunds: [
            {
              id: 'm',
              type: 'store',
              amount: 10,
              options: ['failed', 'unpaid', 'failed', 'unknown'],
              explanation: 'Multiple options',
              orderNumber: 'TT-1',
              receiptIds: ['r1'],
            },
            {
              id: 'n',
              type: 'store',
              amount: 5,
              options: [],
              explanation: 'No options',
              orderNumber: 'TT-2',
              receiptIds: ['r2'],
            },
          ],
        },
      },
    });
    const refunds = data.entries['2026-12-21'].refunds;
    expect(refunds[0]).toMatchObject({ id: 'm', options: ['unpaid', 'failed'] });
    expect(refunds[1]).toMatchObject({ id: 'n', options: ['refund'] });
  });

  it('normalises incidences, staff and requests', () => {
    const data = normalizeData({
      weeklyReports: {
        '2026-12-21': {
          staff: '  Rota covered; new starter shadowed Monday.  ',
          requests: 'Approve extra cover for New Year weekend.',
          incidences: [
            { id: 'i1', date: '2026-12-23', details: 'Customer slip near café entrance.' },
            { id: 'i2', date: '2026-12-21', details: '  ' },
            { id: 'i3', date: '2026-12-28', details: 'Outside the report week' },
            { id: 'i4', date: 'not-a-date', details: 'Bad date' },
            { id: 'i5', date: '2026-12-24', details: 'Tills offline for 15 minutes.' },
            'nonsense',
          ],
        },
        '2026-12-28': {
          staff: [
            { id: 's1', name: 'Maya', details: 'Great week on the shop floor.' },
            { id: 's2', name: 'Tom', details: '' },
            { id: 's3', name: '', details: '' },
            { id: 's4', details: 'Covered Tuesday sickness.' },
            'nonsense',
          ],
          requests: [
            { id: 'r1', details: 'Approve extra weekend cover.' },
            { id: 'r2', details: '   ' },
            { id: 'r3', details: 'Replace the café fridge.' },
            'nonsense',
          ],
        },
      },
    });
    const legacy = data.weeklyReports['2026-12-21'];
    // Legacy string staff/requests migrate to the first entry in each list.
    expect(legacy.staff).toEqual([
      { id: expect.any(String), name: '', details: '  Rota covered; new starter shadowed Monday.  ' },
    ]);
    expect(legacy.requests).toEqual([
      { id: expect.any(String), details: 'Approve extra cover for New Year weekend.' },
    ]);
    expect(legacy.incidences).toEqual([
      { id: 'i1', date: '2026-12-23', details: 'Customer slip near café entrance.' },
      { id: 'i5', date: '2026-12-24', details: 'Tills offline for 15 minutes.' },
    ]);

    const list = data.weeklyReports['2026-12-28'];
    expect(list.staff).toEqual([
      { id: 's1', name: 'Maya', details: 'Great week on the shop floor.' },
      { id: 's2', name: 'Tom', details: '' },
      { id: 's4', name: '', details: 'Covered Tuesday sickness.' },
    ]);
    expect(list.requests).toEqual([
      { id: 'r1', details: 'Approve extra weekend cover.' },
      { id: 'r3', details: 'Replace the café fridge.' },
    ]);
  });

  it('migrates version 1 data (refunds number, footfall, weeklyNotes)', () => {
    const legacy = {
      version: 1,
      settings: { storeName: 'Old Store', managerName: 'Vik', currency: 'GBP', weekStartsOn: 1, pdfPassword: 'pw' },
      entries: {
        '2026-12-21': {
          date: '2026-12-21',
          grossSales: 500,
          transactions: 20,
          refunds: 15.5,
          footfall: 99,
          laborHours: 8,
          notes: 'Busy day',
          updatedAt: '2026-12-21T19:00:00.000Z',
        },
      },
      weeklyNotes: { '2026-12-21': 'Old commentary text' },
    };
    const data = normalizeData(legacy);
    expect(data.version).toBe(2);
    expect(data.entries['2026-12-21'].refunds).toEqual([]);
    expect(data.entries['2026-12-21'].grossSales).toBe(500);
    expect(data.entries['2026-12-21'].notes).toContain('Busy day');
    expect(data.entries['2026-12-21'].notes).toContain('15.50');
    expect('footfall' in data.entries['2026-12-21']).toBe(false);
    expect(data.weeklyReports['2026-12-21']).toEqual(
      emptyWeeklyReport({ commentary: 'Old commentary text' }),
    );
  });

  it('treats a missing weekStartsOn as Monday and keeps Sunday as 0', () => {
    expect(normalizeData({ settings: { weekStartsOn: 0 } }).settings.weekStartsOn).toBe(0);
    expect(normalizeData({ settings: { weekStartsOn: 5 } }).settings.weekStartsOn).toBe(1);
    expect(normalizeData({ settings: { theme: 'dark' } }).settings.theme).toBe('dark');
    expect(normalizeData({ settings: { theme: 'light' } }).settings.theme).toBe('light');
    expect(normalizeData({ settings: { theme: 'system' } }).settings.theme).toBe('system');
    expect(normalizeData({ settings: { theme: 'sepia' } }).settings.theme).toBe('light');
    expect(normalizeData({ settings: {} }).settings.weekStartsOn).toBe(1);
  });

  it('rounds money to cents', () => {
    expect(roundMoney(10.005)).toBe(10.01);
    expect(roundMoney(0.1 + 0.2)).toBe(0.3);
    expect(roundMoney(1234.567)).toBe(1234.57);
    expect(roundMoney(0)).toBe(0);
  });
});

describe('queries', () => {
  it('collects referenced receipt ids', () => {
    const ids = collectReceiptIds(sampleData());
    expect([...ids].sort()).toEqual([
      'attach-sample-1',
      'g4s-sample-1',
      'rcpt-sample-1',
      'rcpt-sample-2',
      'rcpt-sample-3',
    ]);
  });

  it('counts non-empty weekly reports', () => {
    const data = sampleData();
    // Sample data: the current week plus 11 incomplete historical weeks with totals only.
    expect(countWeeklyReports(data)).toBe(12);
    data.weeklyReports['2026-12-28'] = emptyWeeklyReport();
    data.weeklyReports['2027-01-04'] = emptyWeeklyReport({
      sickness: [
        { id: 's', date: '2026-12-21', employeeName: 'Jamie', coverDetails: 'One day' },
      ],
    });
    data.weeklyReports['2027-01-11'] = emptyWeeklyReport({
      maintenance: [{ id: 'm', ticket: '', details: 'Loose shelf' }],
    });
    expect(isWeeklyReportEmpty(emptyWeeklyReport())).toBe(true);
    expect(isWeeklyReportEmpty(emptyWeeklyReport({ weeklyTakings: 1200, incomplete: true }))).toBe(false);
    expect(
      isWeeklyReportEmpty(
        emptyWeeklyReport({ g4sCollection: { date: '', amount: 500, receiptId: null } }),
      ),
    ).toBe(false);
    expect(
      isWeeklyReportEmpty(
        emptyWeeklyReport({ staff: [{ id: 's', name: 'Maya', details: 'Rota notes' }] }),
      ),
    ).toBe(false);
    expect(
      isWeeklyReportEmpty(
        emptyWeeklyReport({ requests: [{ id: 'r', details: 'Extra cover request' }] }),
      ),
    ).toBe(false);
    expect(
      isWeeklyReportEmpty(
        emptyWeeklyReport({
          incidences: [{ id: 'i', date: '2026-12-21', details: 'Slip near entrance' }],
        }),
      ),
    ).toBe(false);
    expect(countWeeklyReports(data)).toBe(14);
  });

  it('normalises cash reconciliation, deposits and weekly takings fields', () => {
    const data = normalizeData({
      settings: {
        postOfficeEnabled: true,
        g4sEnabled: true,
      },
      entries: {
        '2026-12-21': {
          grossSales: 1000,
          transactions: 10,
          refunds: [],
          expectedCash: 200.5,
          actualCash: 198.25,
          postOfficeDeposit: 150,
        },
        '2026-12-22': {
          grossSales: 500,
          transactions: 5,
          refunds: [],
          expectedCash: -1,
          actualCash: null,
          postOfficeDeposit: 'nope',
        },
      },
      weeklyReports: {
        '2026-12-21': {
          weeklyTakings: 1234.5,
          incomplete: false,
          g4sCollection: 800,
        },
        '2026-12-14': {
          weeklyTakings: 999,
          incomplete: true,
        },
      },
    });
    expect(data.settings.postOfficeEnabled).toBe(true);
    expect(data.settings.g4sEnabled).toBe(true);
    expect(data.entries['2026-12-21']).toMatchObject({
      expectedCash: 200.5,
      actualCash: 198.25,
      postOfficeDeposit: 150,
    });
    expect(data.entries['2026-12-22']).toMatchObject({
      expectedCash: null,
      actualCash: null,
      postOfficeDeposit: null,
    });
    expect(data.weeklyReports['2026-12-21']).toMatchObject({
      weeklyTakings: 1234.5,
      incomplete: false,
      g4sCollection: { date: '', amount: 800, receiptId: null },
    });
    expect(data.weeklyReports['2026-12-14']).toMatchObject({
      weeklyTakings: 999,
      incomplete: true,
      g4sCollection: null,
    });
  });

  it('normalises payroll, structured G4S collections, sickness entries and legacy fields', () => {
    const data = normalizeData({
      entries: {
        '2026-12-21': {
          grossSales: 100,
          transactions: 2,
          refunds: [],
          needsInfo: true,
        },
      },
      weeklyReports: {
        '2026-12-21': {
          totalPayrollCost: 450.5,
          sickness: [
            { id: 's1', date: '2026-12-22', employeeName: 'Jamie', coverDetails: 'Covered by Sam' },
            { id: 's2', date: '2026-12-28', employeeName: 'Outside week', coverDetails: '' },
            { id: 's3', date: '2026-12-23', employeeName: '', coverDetails: '' },
          ],
          g4sCollection: { date: '2026-12-24', amount: 1450, receiptId: 'g4s-1' },
        },
        '2026-12-14': {
          sickness: 'Legacy sickness note',
          g4sCollection: 800,
        },
        '2026-12-07': {
          g4sCollection: { date: 'not-a-date', amount: null, receiptId: 'rcpt-1' },
        },
      },
    });
    expect(data.entries['2026-12-21'].needsInfo).toBe(true);
    expect(data.weeklyReports['2026-12-21']).toMatchObject({
      totalPayrollCost: 450.5,
      sickness: [
        { id: 's1', date: '2026-12-22', employeeName: 'Jamie', coverDetails: 'Covered by Sam' },
      ],
      sicknessLegacy: '',
      g4sCollection: { date: '2026-12-24', amount: 1450, receiptId: 'g4s-1' },
    });
    expect(data.weeklyReports['2026-12-14']).toMatchObject({
      sickness: [],
      sicknessLegacy: 'Legacy sickness note',
      g4sCollection: { date: '', amount: 800, receiptId: null },
    });
    expect(data.weeklyReports['2026-12-07'].g4sCollection).toEqual({
      date: '',
      amount: null,
      receiptId: 'rcpt-1',
    });
  });
});

async function unzipEntries(
  bytes: Uint8Array,
  password?: string,
): Promise<Record<string, Uint8Array>> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes));
  try {
    const files: Record<string, Uint8Array> = {};
    for (const entry of await reader.getEntries()) {
      if (entry.directory) continue;
      files[entry.filename] = await entry.getData(
        new Uint8ArrayWriter(),
        entry.encrypted && password ? { password } : undefined,
      );
    }
    return files;
  } finally {
    await reader.close();
  }
}

describe('backup archives', () => {
  it('round-trips data and receipt images through an encrypted v5 ZIP backup', async () => {
    const data = sampleData();
    const receipts = sampleReceipts();
    const password = 'preview-pass-123';
    const bytes = await buildBackupArchive(data, receipts, new Date('2026-12-25T18:00:00.000Z'), password);

    expect(await backupNeedsPassword(bytes, 'viks-weekly-report-backup-2026-12-25.zip')).toBe(true);
    const entries = await unzipEntries(bytes);
    expect(Object.keys(entries)).toContain('manifest.json');
    expect(Object.keys(entries)).toContain('encrypted/backup.json');
    expect(Object.keys(entries).filter((name) => name.startsWith('encrypted/images/'))).toHaveLength(
      receipts.length,
    );
    expect(Object.keys(entries).some((name) => name === 'backup.json')).toBe(false);

    const envelope = JSON.parse(strFromU8(entries['manifest.json'])) as {
      app: string;
      version: number;
      exportedAt: string;
      encryption: { cipher: string; kdf: string; iterations: number; salt: string };
    };
    expect(envelope.app).toBe(BACKUP_APP_ID);
    expect(envelope.version).toBe(BACKUP_VERSION);
    expect(envelope.version).toBe(5);
    expect(envelope.exportedAt).toBe('2026-12-25T18:00:00.000Z');
    expect(envelope.encryption).toMatchObject({
      cipher: 'AES-256-GCM',
      kdf: 'PBKDF2-HMAC-SHA256',
    });
    expect(envelope.encryption.iterations).toBeGreaterThanOrEqual(600_000);
    expect(envelope.encryption.salt.length).toBeGreaterThan(20);

    const raw = Buffer.from(bytes).toString('latin1');
    expect(raw).not.toContain('Riverside Books & Coffee');
    expect(raw).not.toContain(password);
    expect(raw).not.toContain('rcpt-sample-1');

    const restored = await parseBackupFile(bytes, 'viks-weekly-report-backup-2026-12-25.zip', password);
    expect(restored.data).toEqual(data);
    expect(restored.data.settings.pdfPassword).toBe(password);
    expect(restored.receipts).toEqual(receipts);
  });

  it('uses a fresh salt and IV per backup and rejects weakened KDF headers', async () => {
    const data = sampleData();
    const password = 'correct horse battery staple 42!';
    const now = new Date('2026-12-25T18:00:00.000Z');
    const first = await buildBackupArchive(data, sampleReceipts(), now, password);
    const second = await buildBackupArchive(data, sampleReceipts(), now, password);
    const firstEntries = await unzipEntries(first);
    const secondEntries = await unzipEntries(second);
    const firstEnvelope = JSON.parse(strFromU8(firstEntries['manifest.json'])) as {
      encryption: { salt: string };
    };
    const secondEnvelope = JSON.parse(strFromU8(secondEntries['manifest.json'])) as {
      encryption: { salt: string };
    };
    expect(firstEnvelope.encryption.salt).not.toBe(secondEnvelope.encryption.salt);
    for (const name of Object.keys(firstEntries).filter((entry) => entry.startsWith('encrypted/'))) {
      expect(firstEntries[name], name).not.toEqual(secondEntries[name]);
    }

    const weakenedEntries: Record<string, Uint8Array> = {};
    for (const [name, bytes] of Object.entries(firstEntries)) {
      weakenedEntries[name] =
        name === 'manifest.json'
          ? strToU8(
              JSON.stringify({
                ...firstEnvelope,
                encryption: { ...firstEnvelope.encryption, iterations: 1000 },
              }),
            )
          : bytes;
    }
    const weakened = zipSync(weakenedEntries, { level: 0 });
    await expect(parseBackupFile(weakened, 'backup.zip', password)).rejects.toThrow(
      /unsupported encryption format/i,
    );
  });

  it('refuses to export a backup without an encryption password', async () => {
    await expect(buildBackupArchive(sampleData(), [], new Date(), '')).rejects.toThrow(/encryption password/i);
    await expect(buildBackupArchive(sampleData(), [], new Date(), '   ')).rejects.toThrow(/encryption password/i);
  });

  it('requires the correct encryption password to import an encrypted backup', async () => {
    const data = sampleData();
    data.settings.pdfPassword = 'old-password';
    const receipts = sampleReceipts();
    const bytes = await buildBackupArchive(data, receipts, new Date('2026-12-25T18:00:00.000Z'), 'Archive-Pass-42');

    await expect(parseBackupFile(bytes, 'backup.zip')).rejects.toThrow(/encrypted/i);
    await expect(parseBackupFile(bytes, 'backup.zip', 'wrong')).rejects.toThrow(/incorrect/i);
    const restored = await parseBackupFile(bytes, 'backup.zip', 'Archive-Pass-42');
    expect(restored.data.settings.pdfPassword).toBe('Archive-Pass-42');
    expect(restored.data.entries).toEqual(data.entries);
    expect(restored.data.weeklyReports).toEqual(data.weeklyReports);
    expect(restored.receipts).toEqual(receipts);
  });

  it('reuses a saved encryption password to unlock a matching backup', async () => {
    const data = sampleData();
    const bytes = await buildBackupArchive(data, [], new Date('2026-12-25T18:00:00.000Z'), 'saved-password');

    const restored = await tryParseEncryptedBackupWithPassword(bytes, 'backup.zip', 'saved-password');
    expect(restored?.data.settings.pdfPassword).toBe('saved-password');
    expect(restored?.data.entries).toEqual(data.entries);
    expect(await tryParseEncryptedBackupWithPassword(bytes, 'backup.zip', 'different')).toBeNull();
    expect(await tryParseEncryptedBackupWithPassword(bytes, 'backup.zip', '   ')).toBeNull();
  });

  it('includes every stored receipt image in the archive, not only referenced ones', async () => {
    const data = sampleData();
    const extra = {
      id: 'unused-image',
      dataUrl: 'data:image/png;base64,AAAA',
      name: 'unused.png',
      createdAt: '2026-12-01T10:00:00.000Z',
    };
    const invalid = {
      id: 'not-an-image',
      dataUrl: 'javascript:alert(1)',
      name: 'evil.txt',
      createdAt: '',
    };
    const password = 'preview-pass-123';
    const bytes = await buildBackupArchive(
      data,
      [...sampleReceipts(), extra, invalid],
      new Date('2026-12-25T18:00:00.000Z'),
      password,
    );
    const entries = await unzipEntries(bytes);
    expect(Object.keys(entries).filter((name) => name.startsWith('encrypted/images/'))).toHaveLength(
      sampleReceipts().length + 1,
    );

    const restored = await parseBackupFile(bytes, 'backup.zip', password);
    expect(restored.receipts.map((receipt) => receipt.id)).toContain('unused-image');
    expect(restored.receipts.map((receipt) => receipt.id)).not.toContain('not-an-image');
    expect(restored.receipts.find((receipt) => receipt.id === 'unused-image')?.dataUrl).toBe(
      'data:image/png;base64,AAAA',
    );
    expect(restored.data).toEqual(data);
  });

  it('skips invalid or missing image entries inside an older unencrypted backup archive', async () => {
    const data = sampleData();
    const manifest = {
      app: BACKUP_APP_ID,
      version: BACKUP_VERSION,
      exportedAt: '2026-12-25T18:00:00.000Z',
      data,
      receipts: [
        { id: 'good', name: 'good.png', createdAt: '', mime: 'image/png', file: 'images/0001.png' },
        { id: 'wrong-mime', name: 'x', createdAt: '', mime: 'text/html', file: 'images/0002.html' },
        { id: 'missing-file', name: 'x', createdAt: '', mime: 'image/jpeg', file: 'images/nope.jpg' },
      ],
    };
    const archive = zipSync({
      'backup.json': strToU8(JSON.stringify(manifest)),
      'images/0001.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
      'images/0002.html': strToU8('<script>alert(1)</script>'),
    });
    expect(await backupNeedsPassword(archive, 'backup.zip')).toBe(false);
    const restored = await parseBackupFile(archive, 'backup.zip');
    expect(restored.data).toEqual(data);
    expect(restored.receipts).toHaveLength(1);
    expect(restored.receipts[0].id).toBe('good');
    expect(restored.receipts[0].dataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('still imports older version 2 JSON backups with base64 images', async () => {
    const data = sampleData();
    const legacyV2 = {
      app: BACKUP_APP_ID,
      version: 2,
      exportedAt: '2026-12-25T18:00:00.000Z',
      data,
      receipts: sampleReceipts(),
    };
    expect(await backupNeedsPassword(jsonBytes(legacyV2), 'viks-weekly-report-backup-2026-12-25.json')).toBe(false);
    const restored = await parseBackupFile(jsonBytes(legacyV2), 'viks-weekly-report-backup-2026-12-25.json');
    expect(restored.data).toEqual(data);
    expect(restored.receipts).toEqual(sampleReceipts());
  });

  it('drops invalid receipt entries from older JSON backups', async () => {
    const data = sampleData();
    const legacyV2 = {
      app: BACKUP_APP_ID,
      version: 2,
      data,
      receipts: [
        { id: 'bad', dataUrl: 'javascript:alert(1)', name: 'evil', createdAt: '' },
        { id: 'rcpt-unknown', dataUrl: 'data:image/png;base64,AAAA', name: 'x.png', createdAt: '' },
      ],
    };
    const restored = await parseBackupFile(jsonBytes(legacyV2), 'old.json');
    expect(restored.data.entries['2026-12-21'].refunds).toHaveLength(2);
    expect(restored.receipts.map((receipt) => receipt.id)).toEqual(['rcpt-unknown']);
  });

  it('still imports legacy zip.js-encrypted v4 backup archives', async () => {
    const data = sampleData();
    const password = 'Archive-Pass-42';
    const manifest = {
      app: BACKUP_APP_ID,
      version: 4,
      exportedAt: '2026-12-25T18:00:00.000Z',
      data: { ...data, settings: { ...data.settings, pdfPassword: '' } },
      receipts: [],
    };
    const writer = new ZipWriter(new Uint8ArrayWriter());
    await writer.add('backup.json', new Uint8ArrayReader(strToU8(JSON.stringify(manifest))), {
      password,
      encryptionStrength: 3,
      level: 6,
    });
    const bytes = await writer.close();
    expect(await backupNeedsPassword(bytes, 'legacy.zip')).toBe(true);
    await expect(parseBackupFile(bytes, 'legacy.zip')).rejects.toThrow(/encrypted/i);
    const restored = await parseBackupFile(bytes, 'legacy.zip', password);
    expect(restored.data.settings.storeName).toBe(data.settings.storeName);
    expect(restored.data.entries).toEqual(data.entries);
    expect(restored.data.settings.pdfPassword).toBe(password);
  });

  it('still imports version 3 backup archives and migrates their weekly fields', async () => {
    const archive = zipSync({
      'backup.json': strToU8(
        JSON.stringify({
          app: BACKUP_APP_ID,
          version: 3,
          data: {
            settings: { g4sEnabled: true },
            weeklyReports: {
              '2026-12-21': {
                sickness: 'Old free-text sickness note',
                g4sCollection: 800,
              },
            },
          },
          receipts: [],
        }),
      ),
    });
    expect(await backupNeedsPassword(archive, 'backup.zip')).toBe(false);
    const restored = await parseBackupFile(archive, 'backup.zip');
    expect(restored.data.weeklyReports['2026-12-21']).toMatchObject({
      sickness: [],
      sicknessLegacy: 'Old free-text sickness note',
      g4sCollection: { date: '', amount: 800, receiptId: null },
    });
  });

  it('accepts backups from version 1 of the app', async () => {
    const legacyBackup = {
      app: LEGACY_BACKUP_APP_ID,
      version: 1,
      exportedAt: '2026-12-24T10:00:00.000Z',
      data: {
        version: 1,
        settings: { storeName: 'Old Store', currency: 'GBP', weekStartsOn: 1, pdfPassword: 'pw' },
        entries: {
          '2026-12-21': { grossSales: 500, transactions: 20, refunds: 10, footfall: 80, laborHours: 8, notes: 'Hi' },
        },
        weeklyNotes: { '2026-12-21': 'Old note' },
      },
    };
    const restored = await parseBackupFile(jsonBytes(legacyBackup), 'legacy.json');
    expect(restored.receipts).toEqual([]);
    expect(restored.data.entries['2026-12-21'].refunds).toEqual([]);
    expect(restored.data.entries['2026-12-21'].grossSales).toBe(500);
    expect(restored.data.weeklyReports['2026-12-21'].commentary).toBe('Old note');
  });

  it('rejects files that are not valid backups', async () => {
    await expect(parseBackupFile(new TextEncoder().encode('not json at all'))).rejects.toThrow(/valid backup/i);
    await expect(parseBackupFile(jsonBytes([]))).rejects.toThrow(/backup file/i);
    await expect(parseBackupFile(jsonBytes({ app: 'other', version: 2, data: {} }))).rejects.toThrow(/backup file/i);
    await expect(
      parseBackupFile(jsonBytes({ app: 'viks-weekly-report-tool', version: 99, data: {} })),
    ).rejects.toThrow(/different version/i);
    await expect(
      parseBackupFile(new TextEncoder().encode('{ definitely not a zip or json')),
    ).rejects.toThrow(/valid backup/i);

    const missingManifest = zipSync({ 'images/0001.png': new Uint8Array([1, 2, 3]) });
    await expect(parseBackupFile(missingManifest, 'broken.zip')).rejects.toThrow(/missing its backup\.json/i);

    const wrongApp = zipSync({
      'backup.json': strToU8(
        JSON.stringify({ app: 'something-else', version: BACKUP_VERSION, data: {} }),
      ),
    });
    await expect(parseBackupFile(wrongApp, 'other.zip')).rejects.toThrow(/backup archive/i);

    const wrongVersion = zipSync({
      'backup.json': strToU8(
        JSON.stringify({ app: BACKUP_APP_ID, version: 99, data: {} }),
      ),
    });
    await expect(parseBackupFile(wrongVersion, 'future.zip')).rejects.toThrow(/different version/i);
  });
});
