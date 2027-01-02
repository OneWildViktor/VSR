import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildWeeklyReportPdf, weeklyReportFilename } from '../src/report';
import type { ReceiptRecord } from '../src/types';
import { sampleData, sampleReceipts } from './helpers';

const previewDir = process.env.PREVIEW_DIR;

function receiptMap(receipts: ReceiptRecord[] = sampleReceipts()): Map<string, ReceiptRecord> {
  return new Map(receipts.map((receipt) => [receipt.id, receipt]));
}

/** Extract text with poppler's pdftotext when available; null keeps tests portable. */
function extractPdfText(bytes: Uint8Array): string | null {
  const probe = spawnSync('pdftotext', ['-v'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return null;
  const dir = mkdtempSync(join(tmpdir(), 'vsr-report-'));
  try {
    const file = join(dir, 'report.pdf');
    writeFileSync(file, bytes);
    const result = spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
    if (result.error || result.status !== 0) return null;
    return result.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('weekly report PDF', () => {
  it('writes preview PDFs when PREVIEW_DIR is set', async () => {
    if (!previewDir) return;
    mkdirSync(previewDir, { recursive: true });
    const data = sampleData();
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', {
      now: new Date(2026, 11, 25, 18, 30),
      receipts: receiptMap(),
    });
    expect(bytes.byteLength).toBeGreaterThan(5000);
    writeFileSync(`${previewDir}/weekly-report.pdf`, bytes);
  });

  it('builds an encrypted PDF and embeds receipt photos', async () => {
    const data = sampleData();
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { receipts: receiptMap() });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    const raw = Buffer.from(bytes).toString('latin1');
    // The encryption dictionary is present, while content and metadata stay encrypted.
    expect(raw).toContain('/Encrypt');
    expect(raw).not.toContain('Riverside Books');
    expect(raw).not.toContain('Weekly Store Report');
    expect(raw).not.toContain('FM-2041');

    // The two receipt photos add a noticeable amount of embedded image data.
    const withoutReceipts = await buildWeeklyReportPdf(data, '2026-12-21');
    expect(bytes.byteLength).toBeGreaterThan(withoutReceipts.byteLength + 20_000);
  });

  it('still builds when a receipt photo is missing or unreadable', async () => {
    const data = sampleData();
    const receipts = receiptMap();
    receipts.delete('rcpt-sample-2');
    receipts.set('rcpt-sample-1', {
      id: 'rcpt-sample-1',
      dataUrl: 'data:image/webp;base64,AAAA',
      name: 'unsupported.webp',
      createdAt: '',
    });
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { receipts });
    expect(bytes.byteLength).toBeGreaterThan(2000);
  });

  it('builds an unencrypted PDF when no password is set', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21');
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    const raw = Buffer.from(bytes).toString('latin1');
    expect(raw).not.toContain('/Encrypt');
  });

  it('draws each daily table value once', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    const text = extractPdfText(
      await buildWeeklyReportPdf(data, '2026-12-21', { receipts: receiptMap() }),
    );
    if (!text) return;
    const firstPage = text.split('\f')[0];
    expect(firstPage.match(/£4,820\.50/g)).toHaveLength(1);
    expect(firstPage.match(/£6,120\.80/g)).toHaveLength(1);
    expect(firstPage.match(/£0\.00/g)).toHaveLength(1);
    expect(firstPage.match(/Wed 23 Dec/g)).toHaveLength(1);
  });

  it('embeds Instrument Sans for the report typography', async () => {
    const bytes = await buildWeeklyReportPdf(sampleData(), '2026-12-21', { encrypt: false });
    const raw = Buffer.from(bytes).toString('latin1');
    expect(raw).toContain('InstrumentSans-Regular');
    expect(raw).toContain('InstrumentSans-SemiBold');
    expect(raw).not.toContain('Helvetica');
  });

  it('can build an unencrypted PDF even when an encryption password is saved', async () => {
    const data = sampleData();
    expect(data.settings.pdfPassword).not.toBe('');
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { encrypt: false });
    const raw = Buffer.from(bytes).toString('latin1');
    expect(raw).not.toContain('/Encrypt');
  });

  it('handles an empty week without throwing', async () => {
    const data = sampleData();
    const bytes = await buildWeeklyReportPdf(data, '2027-01-04');
    expect(bytes.byteLength).toBeGreaterThan(500);
  });

  it('handles very long notes and commentary across pages', async () => {
    const data = sampleData();
    data.settings.storeName = '';
    data.entries['2026-12-21'].notes = 'Long note text. '.repeat(320);
    const report = data.weeklyReports['2026-12-21'];
    report.reasons = 'Reasons paragraph. '.repeat(160);
    report.highlights = 'Highlights paragraph. '.repeat(160);
    report.maintenance = Array.from({ length: 14 }, (_, index) => ({
      id: `m-${index}`,
      ticket: `FM-${3000 + index}`,
      details: `Maintenance item ${index + 1}: long description. `.repeat(8),
    }));
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { receipts: receiptMap() });
    if (previewDir) writeFileSync(`${previewDir}/weekly-report-long.pdf`, bytes);
    expect(bytes.byteLength).toBeGreaterThan(20_000);
  });

  it('embeds the courier cash collection receipt photo in the report', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    const withG4s = receiptMap();
    const withoutG4s = receiptMap(sampleReceipts().filter((receipt) => receipt.id !== 'g4s-sample-1'));
    const bytesWith = await buildWeeklyReportPdf(data, '2026-12-21', { receipts: withG4s });
    const bytesWithout = await buildWeeklyReportPdf(data, '2026-12-21', { receipts: withoutG4s });
    expect(bytesWith.byteLength).toBeGreaterThan(bytesWithout.byteLength + 5_000);
  });

  it('renders labour cost percentage, structured sickness, courier cash collection strip and till links', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { receipts: receiptMap() });
    if (previewDir) writeFileSync(`${previewDir}/weekly-report-unencrypted.pdf`, bytes);
    const text = extractPdfText(bytes);
    if (!text) return;
    // Labour cost percentage without exposing the payroll total.
    expect(text).toContain('24.0%');
    expect(text).not.toContain('4,855.57');
    // Courier cash collection horizontal strip with date, amount.
    expect(text).toContain('Courier cash collection');
    expect(text).toContain('1,450.00');
    // Narrative order and structured sickness entries.
    const reasonsIndex = text.indexOf('Reasons for being up or down vs previous week');
    const highlightsIndex = text.indexOf('Highlights from last week');
    const roadworksIndex = text.indexOf('Road works & other issues affecting performance');
    const sicknessIndex = text.indexOf('Sickness', roadworksIndex);
    expect(reasonsIndex).toBeGreaterThan(-1);
    expect(highlightsIndex).toBeGreaterThan(reasonsIndex);
    expect(roadworksIndex).toBeGreaterThan(highlightsIndex);
    expect(sicknessIndex).toBeGreaterThan(roadworksIndex);
    expect(text).toContain('Jamie');
    expect(text).toContain('Covered by seasonal staff.');
    // Daily summary heading includes takings and AOV.
    expect(text).toMatch(/Mon 21 Dec\s+·\s+£4,820\.50\s+·\s+£25\.92 AOV/);
    // Week in review includes section counts and the cash reconciliation has deposit cards.
    expect(text).toContain('Sickness: 1 absence.');
    expect(text).toContain('Outstanding maintenance: 2 tickets.');
    expect(text).toContain('Incidences: 2 recorded.');
    expect(text).toContain('Staff updates: 2 notes.');
    expect(text).toContain('Post Office Deposits');
    expect(text).toContain('Total Post Office deposits');
    expect(text).toContain('Appendix: Courier cash collection');
    expect(text).toContain('Appendix: Events receipts and attachments');
    expect(text).not.toContain('Event · Refund · Order TT-1042');
    expect(text).toContain('Refund · Order TT-1042');
    expect(text).toContain('Staff Updates');
    // Till rows include order numbers, with platform refunds after till rows.
    expect(text).toContain('TT-1042');
    expect(text).toContain('TT-1047');
    expect(text).toContain('Till');
    expect(text).toContain('Till notes');
    expect(text).not.toContain('Till events');
    expect(text).not.toContain('2 events');
    expect(text).not.toContain('1 refund');
    expect(text).not.toContain('0 refunds');
    expect(text).toContain('Refund · Order TT-1042');
    expect(text).toContain('Deliveroo');
    expect(text).toContain('Uber Eats');
    expect(text).toContain('Just Eat');
    expect(text).not.toContain('DELIVEROO REFUND');
    expect(text.indexOf('Refund · Order TT-1042')).toBeLessThan(
      text.indexOf('Platform refunds'),
    );
    // Branding sign-off with copyright.
    expect(text).toContain('Made with VSR');
    expect(text).not.toContain("Made with Vik's Store Report");
    expect(text).toContain('OneWildViktor');
  });

  it('handles legacy till refund and legacy courier cash collection with missing receipt', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    const entry = data.entries['2026-12-21'];
    entry.refunds = entry.refunds.map((refund) =>
      refund.type === 'store' ? { ...refund, orderNumber: '' } : refund,
    );
    const report = data.weeklyReports['2026-12-21'];
    report.g4sCollection = { date: '', amount: 900, receiptId: null };
    report.sickness = [];
    report.sicknessLegacy = '';
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { receipts: receiptMap() });
    if (previewDir) writeFileSync(`${previewDir}/weekly-report-legacy.pdf`, bytes);
    expect(bytes.byteLength).toBeGreaterThan(5000);
    const text = extractPdfText(bytes);
    if (!text) return;
    expect(text).toContain('Date not recorded');
    expect(text).toContain('Receipt');
    expect(text).toContain('missing');
    expect(text).toContain('900.00');
    // No structured or legacy sickness content -> Sickness section omitted entirely.
    expect(text).not.toContain('Covered by seasonal staff.');
    expect(text).not.toMatch(/\bSickness\b/);
  });

  it('renders weekly notes under the Notes heading', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    const report = data.weeklyReports['2026-12-21'];
    report.sickness = [];
    report.sicknessLegacy = '';
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { receipts: receiptMap() });
    const text = extractPdfText(bytes);
    if (!text) return;
    expect(text).toContain(
      'A strong Christmas trading week. Watch stock levels of gift sets and mince pies before the New Year weekend.',
    );
    expect(text).toContain('Notes');
  });

  it('renders sickness notes directly without a per-entry Notes label', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    data.weeklyReports['2026-12-21'].commentary = '';
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { receipts: receiptMap() });
    const text = extractPdfText(bytes);
    if (!text) return;
    expect(text).toContain('Jamie');
    expect(text).toContain('Covered by seasonal staff.');
    expect(text).not.toContain('Notes');
  });

  it('shows legacy sickness text in the Sickness section', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    const report = data.weeklyReports['2026-12-21'];
    report.sickness = [];
    report.sicknessLegacy = 'Jamie was off sick on Tuesday; covered by seasonal staff.';
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { receipts: receiptMap() });
    const text = extractPdfText(bytes);
    if (!text) return;
    expect(text).toContain('Sickness');
    expect(text).toContain('Earlier note');
    expect(text).toContain('Jamie was off sick on Tuesday');
  });

  it('only starts Sickness on a new page when it cannot fit with the preceding sections', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    const text = extractPdfText(
      await buildWeeklyReportPdf(data, '2026-12-21', { receipts: receiptMap() }),
    );
    if (!text) return;
    const pages = text.split('\f');
    const narrativePage = pages.find((page) =>
      page.includes('Road works & other issues affecting performance'),
    );
    expect(narrativePage).toBeDefined();
    expect(narrativePage).toContain('Sickness');
    expect(narrativePage).toContain('Covered by seasonal staff.');

    const crowded = sampleData();
    crowded.settings.pdfPassword = '';
    crowded.weeklyReports['2026-12-21'].sickness = Array.from({ length: 24 }, (_, index) => ({
      id: `sick-${index}`,
      date: '2026-12-22',
      employeeName: `Employee ${index + 1}`,
      coverDetails: 'Covered by seasonal staff.',
    }));
    const crowdedText = extractPdfText(
      await buildWeeklyReportPdf(crowded, '2026-12-21', { receipts: receiptMap() }),
    );
    if (!crowdedText) return;
    const crowdedPages = crowdedText.split('\f');
    const roadIndex = crowdedPages.findIndex((page) =>
      page.includes('Road works & other issues affecting performance'),
    );
    expect(roadIndex).toBeGreaterThan(-1);
    expect(crowdedPages[roadIndex]).not.toContain('Sickness');
    expect(crowdedPages.slice(roadIndex + 1).some((page) => page.includes('Sickness'))).toBe(true);
  });

  it('shows every section as a showcase on an empty week', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    const bytes = await buildWeeklyReportPdf(data, '2027-01-04', { receipts: receiptMap() });
    if (previewDir) writeFileSync(`${previewDir}/weekly-report-empty.pdf`, bytes);
    const text = extractPdfText(bytes);
    if (!text) return;
    expect(text).toContain('Not available');
    expect(text).toContain('Not recorded');
    expect(text).toContain('Sickness');
    expect(text).toContain('No outstanding maintenance.');
    expect(text).toContain('No incidences recorded.');
    expect(text).toContain('No staff updates recorded.');
    expect(text).toContain('No requests recorded.');
    expect(text).toContain('No notes recorded.');
  });

  it('omits sections with no content on a report that has week data', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    for (const entry of Object.values(data.entries)) {
      entry.refunds = [];
      entry.notes = '';
    }
    const report = data.weeklyReports['2026-12-21'];
    report.maintenance = [];
    report.incidences = [];
    report.staff = [];
    report.requests = [];
    report.commentary = '';
    report.sickness = [];
    report.sicknessLegacy = '';
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { receipts: receiptMap() });
    const text = extractPdfText(bytes);
    if (!text) return;
    expect(text).not.toContain('Outstanding maintenance');
    expect(text).not.toContain('No outstanding maintenance.');
    expect(text).not.toContain('No incidences recorded.');
    expect(text).not.toContain('No staff updates recorded.');
    expect(text).not.toContain('No requests recorded.');
    expect(text).not.toContain('No notes recorded.');
    expect(text).not.toContain('Till notes');
    expect(text).not.toContain('Till events');
    expect(text).not.toContain('Platform refunds');
    expect(text).not.toContain('Appendix: Events receipts and attachments');
  });

  it('keeps Till and Platform refund sections together with their own notes', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { receipts: receiptMap() });
    const text = extractPdfText(bytes);
    if (!text) return;
    const pages = text.split('\f');
    const refundsPage = pages.find(
      (page) =>
        page.includes('Till notes') &&
        page.includes('Platform refunds') &&
        page.includes('Platform refund notes'),
    );
    expect(refundsPage).toBeTruthy();
    expect(refundsPage).toContain('Type');
    expect(refundsPage).toContain('Order no.');
    expect(refundsPage).not.toContain('EVENT');
  });

  it('shows only refund types that exist', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    for (const entry of Object.values(data.entries)) {
      entry.refunds = entry.refunds.filter((refund) => refund.type === 'store');
    }
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { receipts: receiptMap() });
    const text = extractPdfText(bytes);
    if (!text) return;
    expect(text).toContain('Till');
    expect(text).not.toContain('2 events');
    expect(text).not.toContain('Till events');
    expect(text).toContain('Refund · Order TT-1042');
    expect(text).not.toContain('Deliveroo');
    expect(text).not.toContain('Uber Eats');
    expect(text).not.toContain('Just Eat');
    expect(text).not.toContain('Platform refunds');
  });

  it('omits the courier cash collection appendix when there is no collection', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '';
    data.settings.g4sEnabled = false;
    data.weeklyReports['2026-12-21'].g4sCollection = null;
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { receipts: receiptMap() });
    const text = extractPdfText(bytes);
    if (!text) return;
    expect(text).not.toContain('Appendix: Courier cash collection');
  });

  it('builds a safe filename', () => {
    const data = sampleData();
    expect(weeklyReportFilename(data, '2026-12-21')).toBe(
      '2026-12-21-weekly-report-riverside-books-coffee.pdf',
    );
    data.settings.storeName = '';
    expect(weeklyReportFilename(data, '2026-12-21')).toBe(
      '2026-12-21-weekly-report-store.pdf',
    );
    data.settings.storeName = 'Café & Co. / ★';
    expect(weeklyReportFilename(data, '2026-12-21')).toBe(
      '2026-12-21-weekly-report-cafe-co.pdf',
    );
  });
});
