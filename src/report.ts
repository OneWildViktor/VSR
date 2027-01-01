import {
  PDFDocument,
  PDFString,
  rgb,
  type PDFDict,
  type PDFFont,
  type PDFImage,
  type PDFPage,
  type RGB,
} from '@cantoo/pdf-lib';
// Static weights derived from public/fonts/instrument-sans-latin-wght-normal.woff2
// for PDF embedding (Instrument Sans, SIL Open Font License; see public/fonts/OFL-LICENSE.txt).
import instrumentSansRegularData from './assets/report/InstrumentSans-Regular.ttf?inline';
import instrumentSansSemiBoldData from './assets/report/InstrumentSans-SemiBold.ttf?inline';
import { toISODate } from './dates';
import {
  formatPdfCompactMoney,
  formatPdfDay,
  formatPdfDayCompact,
  formatPdfDayLong,
  formatPdfGenerated,
  formatPdfHours,
  formatPdfInt,
  formatPdfMoney,
  formatPdfPercent,
  formatPdfWeekRange,
} from './format';
import {
  compareTakings,
  missingCashReconciliationDates,
  summarizeWeek,
  totalRefundAmount,
} from './metrics';
import { EXPIRED_ATTACHMENT_MESSAGE, isAttachmentExpired } from './retention';
import { isWeeklyReportEmpty, refundReceiptIds } from './store';
import {
  APP_NAME,
  APP_URL,
  REFUND_STATUS_LABELS,
  REFUND_TYPES,
  REFUND_TYPE_LABELS,
  TILL_EVENT_OPTIONS,
  TILL_EVENT_OPTION_LABELS,
  type AppData,
  type DailyEntry,
  type PlatformRefund,
  type ReceiptRecord,
  type StoreRefund,
} from './types';

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 40;
const CONTENT_W = PAGE_W - MARGIN * 2;
const CONTENT_BOTTOM = PAGE_H - 66; // top-down limit; footer and sign-off live below this

function hex(value: string): RGB {
  const n = Number.parseInt(value.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

const C = {
  ink: hex('#1c1817'),
  inkSoft: hex('#3a3432'),
  text: hex('#2f2a27'),
  muted: hex('#5f5854'),
  faint: hex('#817873'),
  line: hex('#e8e6e3'),
  lineSoft: hex('#f2f1ef'),
  panel: hex('#f7f7f6'),
  white: hex('#ffffff'),
  brand: hex('#d95824'),
  brandBright: hex('#ef8e5a'),
  brandSoft: hex('#fdf0e8'),
  brandText: hex('#9f3300'),
  gold: hex('#df8854'),
  positive: hex('#1e7a45'),
  danger: hex('#b42318'),
  warn: hex('#8a4b08'),
  warnSoft: hex('#fdf4e3'),
  onDarkMuted: hex('#c9bfb8'),
  platformDeliveroo: hex('#00ccbc'),
  platformUberEats: hex('#06c167'),
  platformJustEat: hex('#ff8000'),
} as const;

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
}

function decodeDataUrl(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  const header = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  if (!header.includes(';base64')) {
    return new TextEncoder().encode(decodeURIComponent(payload));
  }
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

let cachedReportFontBytes: { regular: Uint8Array; bold: Uint8Array } | null = null;

function reportFontBytes(): { regular: Uint8Array; bold: Uint8Array } {
  cachedReportFontBytes ??= {
    regular: decodeDataUrl(instrumentSansRegularData),
    bold: decodeDataUrl(instrumentSansSemiBoldData),
  };
  return cachedReportFontBytes;
}

const WINANSI_EXTRAS = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
const CHAR_REPLACEMENTS: Record<string, string> = {
  '\u2192': '->',
  '\u2190': '<-',
  '\u2212': '-',
  '\u2011': '-',
  '\u2010': '-',
  '\u202f': ' ',
  '\u2009': ' ',
  '\u2007': ' ',
  '\u00a0': ' ',
  '\u200b': '',
  '\u200c': '',
  '\u200d': '',
  '\ufeff': '',
};

/** Keep only characters the built-in WinAnsi Helvetica fonts can draw. */
export function sanitizePdfText(input: string): string {
  const normalized = input.normalize('NFC').replace(/\r\n?/g, '\n');
  let out = '';
  for (const ch of normalized) {
    if (ch === '\n') {
      out += ch;
      continue;
    }
    if (ch === '\t') {
      out += ' ';
      continue;
    }
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) continue;
    if (code >= 0x20 && code <= 0x7e) {
      out += ch;
      continue;
    }
    if (code >= 0xa0 && code <= 0xff) {
      out += ch === '\u00a0' ? ' ' : ch;
      continue;
    }
    const replacement = CHAR_REPLACEMENTS[ch];
    if (replacement !== undefined) {
      out += replacement;
      continue;
    }
    if (WINANSI_EXTRAS.has(ch)) {
      out += ch;
      continue;
    }
    // Drop emoji and other astral symbols; mark unsupported BMP characters.
    if (code > 0xffff) continue;
    out += '?';
  }
  return out;
}

interface TextOptions {
  x: number;
  /** Distance from the top edge of the page to the text baseline. */
  baseline: number;
  size: number;
  font: PDFFont;
  color: RGB;
  align?: 'left' | 'center' | 'right';
  opacity?: number;
}

function drawText(page: PDFPage, raw: string, opts: TextOptions): number {
  const content = sanitizePdfText(raw).replace(/\n/g, ' ');
  const width = opts.font.widthOfTextAtSize(content, opts.size);
  let x = opts.x;
  if (opts.align === 'center') x -= width / 2;
  else if (opts.align === 'right') x -= width;
  page.drawText(content, {
    x,
    y: PAGE_H - opts.baseline,
    size: opts.size,
    font: opts.font,
    color: opts.color,
    opacity: opts.opacity,
  });
  return width;
}

function textWidth(raw: string, font: PDFFont, size: number): number {
  return font.widthOfTextAtSize(sanitizePdfText(raw).replace(/\n/g, ' '), size);
}

interface LinkTarget {
  page: PDFPage;
  /** Left edge of the clickable text in PDF points. */
  x: number;
  /** Baseline measured from the top of the page. */
  baseline: number;
  width: number;
  size: number;
}

function addLinkAnnotation(doc: PDFDocument, target: LinkTarget, action: PDFDict): void {
  const padX = 1.2;
  const x1 = target.x - padX;
  const x2 = target.x + target.width + padX;
  const yBottom = PAGE_H - target.baseline - target.size * 0.25;
  const yTop = PAGE_H - target.baseline + target.size * 0.9;
  const annotation = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [x1, yBottom, x2, yTop],
    Border: [0, 0, 0],
    A: action,
  });
  const annotationRef = doc.context.register(annotation);
  target.page.node.addAnnot(annotationRef);
}

function addUriLink(doc: PDFDocument, target: LinkTarget, uri: string): void {
  addLinkAnnotation(
    doc,
    target,
    doc.context.obj({ S: 'URI', URI: PDFString.of(uri) }),
  );
}

function addGoToLink(
  doc: PDFDocument,
  target: LinkTarget,
  destPage: PDFPage,
  destTop: number,
): void {
  const destY = Math.min(PAGE_H, PAGE_H - destTop + 16);
  addLinkAnnotation(
    doc,
    target,
    doc.context.obj({ S: 'GoTo', D: [destPage.ref, 'XYZ', 0, destY, null] }),
  );
}

function addGoToRectLink(
  doc: PDFDocument,
  sourcePage: PDFPage,
  rect: { x: number; top: number; width: number; height: number },
  destPage: PDFPage,
  destTop: number,
): void {
  const destY = Math.min(PAGE_H, PAGE_H - destTop + 16);
  const annotation = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [rect.x, PAGE_H - rect.top - rect.height, rect.x + rect.width, PAGE_H - rect.top],
    Border: [0, 0, 0],
    A: doc.context.obj({ S: 'GoTo', D: [destPage.ref, 'XYZ', 0, destY, null] }),
  });
  const annotationRef = doc.context.register(annotation);
  sourcePage.node.addAnnot(annotationRef);
}

function tillEventOptionText(options: StoreRefund['options']): string {
  const labels = TILL_EVENT_OPTIONS.filter((option) => options.includes(option)).map(
    (option) => TILL_EVENT_OPTION_LABELS[option],
  );
  return labels.length > 0 ? labels.join(', ') : 'No options';
}

function refundStatusColor(status: PlatformRefund['status']): RGB {
  switch (status) {
    case 'dispute-won':
      return C.positive;
    case 'dispute-lost':
    case 'not-disputed':
      return C.danger;
    case 'unable-to-dispute':
      return C.ink;
    default:
      return C.brandText;
  }
}

function platformBrandColor(type: PlatformRefund['type']): RGB {
  switch (type) {
    case 'deliveroo':
      return C.platformDeliveroo;
    case 'ubereats':
      return C.platformUberEats;
    case 'justeat':
      return C.platformJustEat;
  }
}

function fitTextSize(text: string, font: PDFFont, size: number, maxWidth: number, minSize = 8): number {
  const width = textWidth(text, font, size);
  if (width <= maxWidth) return size;
  return Math.max(minSize, (size * maxWidth) / width);
}

function truncateToWidth(raw: string, font: PDFFont, size: number, maxWidth: number): string {
  let text = sanitizePdfText(raw).replace(/\n/g, ' ');
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
  const ellipsis = '…';
  while (text.length > 1 && font.widthOfTextAtSize(text + ellipsis, size) > maxWidth) {
    text = text.slice(0, -1);
  }
  return text + ellipsis;
}

/** Word-wrap text to `maxWidth`. Blank lines in the input are preserved. */
function wrapText(raw: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const input = sanitizePdfText(raw);
  const lines: string[] = [];
  for (const paragraph of input.split('\n')) {
    const words = paragraph.trim().split(/ +/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) {
        lines.push(current);
        current = '';
      }
      if (font.widthOfTextAtSize(word, size) <= maxWidth) {
        current = word;
        continue;
      }
      // A single word wider than the line: split it by characters.
      let chunk = '';
      for (const ch of word) {
        if (chunk && font.widthOfTextAtSize(chunk + ch, size) > maxWidth) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      current = chunk;
    }
    if (current) lines.push(current);
  }
  while (lines.length > 0 && lines[0] === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function topRect(page: PDFPage, x: number, top: number, width: number, height: number, color: RGB): void {
  page.drawRectangle({ x, y: PAGE_H - top - height, width, height, color });
}

function topRoundRect(
  page: PDFPage,
  x: number,
  top: number,
  width: number,
  height: number,
  radius: number,
  color: RGB,
  borderColor?: RGB,
  borderWidth?: number,
): void {
  page.drawRectangle({
    x,
    y: PAGE_H - top - height,
    width,
    height,
    color,
    borderColor,
    borderWidth,
    rx: radius,
    ry: radius,
  });
}

function hLine(page: PDFPage, x1: number, x2: number, top: number, thickness: number, color: RGB): void {
  page.drawRectangle({ x: x1, y: PAGE_H - top - thickness, width: x2 - x1, height: thickness, color });
}

/** Draw the compact vector version of the VSR app icon used on report covers. */
function drawAppMark(page: PDFPage, x: number, top: number, size: number): void {
  topRoundRect(page, x, top, size, size, size * 0.3, C.brand);
  const glyphSize = size * 0.525;
  const origin = (size - glyphSize) / 2;
  const unit = glyphSize / 24;
  const stroke = 2 * unit;
  const radius = stroke / 2;
  const line = (gridX: number, gridTop: number, gridHeight: number): void => {
    topRoundRect(
      page,
      x + origin + (gridX - 1) * unit,
      top + origin + (gridTop - 1) * unit,
      stroke,
      gridHeight * unit,
      radius,
      C.ink,
    );
  };
  line(3, 3, 20);
  topRoundRect(
    page,
    x + origin + 2 * unit,
    top + origin + 20 * unit,
    20 * unit,
    stroke,
    radius,
    C.ink,
  );
  line(8, 12, 7);
  line(13, 8, 11);
  line(18, 14, 5);
}

function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; mime: string } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(dataUrl);
  if (!match) return null;
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return { bytes, mime: match[1].toLowerCase() };
  } catch {
    return null;
  }
}

async function embedReceiptImage(doc: PDFDocument, record: ReceiptRecord): Promise<PDFImage | null> {
  const parsed = dataUrlToBytes(record.dataUrl);
  if (!parsed || parsed.bytes.length === 0) return null;
  try {
    if (parsed.mime === 'image/png') return await doc.embedPng(parsed.bytes);
    if (parsed.mime === 'image/jpeg' || parsed.mime === 'image/jpg') {
      return await doc.embedJpg(parsed.bytes);
    }
    // pdf-lib can only embed PNG and JPEG; other formats are skipped gracefully.
    return null;
  } catch {
    return null;
  }
}

export interface BuildReportOptions {
  /** Override the generation timestamp (used by tests). */
  now?: Date;
  /** Receipt photos keyed by receipt id. Missing receipts are noted in the PDF. */
  receipts?: ReadonlyMap<string, ReceiptRecord> | Record<string, ReceiptRecord>;
  /** Set to false to generate this PDF without encryption even when a password is saved. */
  encrypt?: boolean;
}

function lookupReceipt(
  receipts: BuildReportOptions['receipts'],
  id: string,
): ReceiptRecord | undefined {
  if (!receipts) return undefined;
  if (receipts instanceof Map) return receipts.get(id);
  return (receipts as Record<string, ReceiptRecord>)[id];
}

function randomOwnerPassword(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Build the weekly report PDF. Encryption uses the configured encryption password,
 * unless `options.encrypt` is false or no password is configured.
 */
export async function buildWeeklyReportPdf(
  data: AppData,
  weekStart: string,
  options: BuildReportOptions = {},
): Promise<Uint8Array> {
  const password = options.encrypt === false ? '' : data.settings.pdfPassword.trim();

  const now = options.now ?? new Date();
  const today = toISODate(now);
  const currency = data.settings.currency;
  const storeName = data.settings.storeName.trim() || 'My Store';
  const managerName = data.settings.managerName.trim();
  const weekLabel = formatPdfWeekRange(weekStart);
  const summary = summarizeWeek(data, weekStart);
  const comparison = compareTakings(data, summary.weekStart);
  const hasData = summary.recordedDays > 0;
  const missingCashDates = missingCashReconciliationDates(summary);
  const isProvisional = missingCashDates.length > 0;
  const report = data.weeklyReports[summary.weekStart];

  const dayEntries = summary.days.filter(
    (day): day is { date: string; entry: DailyEntry } => day.entry !== null,
  );

  const refundItems: Array<{ date: string; refund: StoreRefund | PlatformRefund }> = [];
  for (const day of dayEntries) {
    for (const refund of day.entry.refunds) refundItems.push({ date: day.date, refund });
  }
  const platformRefunds = refundItems.filter(
    (item): item is { date: string; refund: PlatformRefund } => item.refund.type !== 'store',
  );
  const storeRefunds = refundItems.filter(
    (item): item is { date: string; refund: StoreRefund } => item.refund.type === 'store',
  );

  const hasReasons = (report?.reasons.trim() ?? '') !== '';
  const incidences = (report?.incidences ?? [])
    .filter((item) => item.details.trim() !== '')
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.date.localeCompare(b.item.date) || a.index - b.index)
    .map(({ item }) => item);
  const staffEntries = (report?.staff ?? []).filter(
    (item) => item.name.trim() !== '' || item.details.trim() !== '',
  );
  const requestEntries = (report?.requests ?? []).filter((item) => item.details.trim() !== '');
  const sicknessEntries = (report?.sickness ?? [])
    .filter(
      (item) =>
        item.date.trim() !== '' ||
        item.employeeName.trim() !== '' ||
        item.coverDetails.trim() !== '',
    )
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.date.localeCompare(b.item.date) || a.index - b.index)
    .map(({ item }) => item);
  const sicknessLegacy = (report?.sicknessLegacy ?? '').trim();
  const hasSickness = sicknessEntries.length > 0 || sicknessLegacy !== '';
  const maintenance = (report?.maintenance ?? []).filter(
    (item) => item.ticket.trim() !== '' || item.details.trim() !== '',
  );
  const notedDays = dayEntries.filter((day) => day.entry.notes.trim() !== '');
  const hasRefunds = storeRefunds.length > 0 || platformRefunds.length > 0;
  const showcase =
    summary.recordedDays === 0 &&
    summary.totalTakings === null &&
    (!report || isWeeklyReportEmpty(report));
  const showSickness = showcase || hasSickness;
  const showMaintenance = showcase || maintenance.length > 0;
  const showRefunds = showcase || hasRefunds;
  const showIncidences = showcase || incidences.length > 0;
  const showStaff = showcase || staffEntries.length > 0;
  const showRequests = showcase || requestEntries.length > 0;
  const showNotes = showcase || (report?.commentary.trim() ?? '') !== '';
  const showPeople = showIncidences || showStaff || showRequests || showNotes;

  const doc = await PDFDocument.create();
  doc.setTitle(`Weekly Store Report – ${storeName} – ${weekLabel}${isProvisional ? ' (Provisional)' : ''}`);
  doc.setAuthor(managerName || storeName);
  doc.setSubject('Weekly store performance report');
  doc.setCreator(APP_NAME);
  doc.setProducer(APP_NAME);
  doc.setCreationDate(now);
  doc.setModificationDate(now);

  const { default: fontkit } = await import('@cantoo/fontkit');
  doc.registerFontkit(fontkit);
  const fontBytes = reportFontBytes();
  const fonts: Fonts = {
    regular: await doc.embedFont(fontBytes.regular, { subset: true }),
    bold: await doc.embedFont(fontBytes.bold, { subset: true }),
  };

  // Embed receipts and attached images up front (embedding is async; drawing is synchronous).
  const embeddedReceipts = new Map<string, PDFImage | null>();
  const receiptIdsToEmbed = new Set<string>();
  for (const { refund } of refundItems) {
    for (const id of refundReceiptIds(refund)) receiptIdsToEmbed.add(id);
  }
  if (report?.g4sCollection?.receiptId) receiptIdsToEmbed.add(report.g4sCollection.receiptId);
  const appendixTargets = new Map<string, { page: PDFPage; top: number }>();
  const pendingAppendixLinks: Array<{ target: LinkTarget; refundId: string }> = [];
  let g4sAppendixTarget: { page: PDFPage; top: number } | null = null;
  let g4sReceiptLink: { page: PDFPage; x: number; top: number; width: number; height: number } | null =
    null;

  for (const id of receiptIdsToEmbed) {
    const record = lookupReceipt(options.receipts, id);
    let image: PDFImage | null = null;
    if (record) {
      try {
        image = await embedReceiptImage(doc, record);
      } catch {
        image = null;
      }
    }
    embeddedReceipts.set(id, image);
  }

  const recordOrderLink = (
    targetPage: PDFPage,
    x: number,
    baseline: number,
    width: number,
    size: number,
    refundId: string,
  ): void => {
    pendingAppendixLinks.push({
      refundId,
      target: { page: targetPage, x, baseline, width, size },
    });
  };

  let page: PDFPage = doc.addPage([PAGE_W, PAGE_H]);
  /** Top-down position of the next content block on the current page. */
  let top = 0;

  const drawRunningHeader = (target: PDFPage): void => {
    drawText(target, `${storeName} — Weekly store report`, {
      x: MARGIN,
      baseline: 30,
      size: 7.6,
      font: fonts.bold,
      color: C.muted,
    });
    drawText(target, weekLabel, {
      x: PAGE_W - MARGIN,
      baseline: 30,
      size: 7.6,
      font: fonts.regular,
      color: C.faint,
      align: 'right',
    });
    if (isProvisional) {
      const weekWidth = textWidth(weekLabel, fonts.regular, 7.6);
      drawText(target, 'Provisional report', {
        x: PAGE_W - MARGIN - weekWidth - 14,
        baseline: 30,
        size: 6.9,
        font: fonts.bold,
        color: C.brandText,
        align: 'right',
      });
    }
    hLine(target, MARGIN, PAGE_W - MARGIN, 39.5, 0.6, C.line);
  };

  const addContinuationPage = (): void => {
    page = doc.addPage([PAGE_W, PAGE_H]);
    drawRunningHeader(page);
    top = 66;
  };

  const ensureSpace = (height: number): void => {
    if (top + height > CONTENT_BOTTOM) addContinuationPage();
  };

  const sectionHeading = (
    title: string,
    yTop: number,
    legend?: { label: string; color?: RGB },
  ): number => {
    page.drawRectangle({
      x: MARGIN,
      y: PAGE_H - yTop - 11.5,
      width: 2.5,
      height: 10.5,
      color: C.brand,
      rx: 1.25,
      ry: 1.25,
    });
    drawText(page, title, {
      x: MARGIN + 9.5,
      baseline: yTop + 10.4,
      size: 11.2,
      font: fonts.bold,
      color: C.ink,
    });
    if (legend) {
      const legendWidth = drawText(page, legend.label, {
        x: PAGE_W - MARGIN,
        baseline: yTop + 10.2,
        size: 7.8,
        font: fonts.regular,
        color: C.muted,
        align: 'right',
      });
      if (legend.color) {
        page.drawEllipse({
          x: PAGE_W - MARGIN - legendWidth - 8,
          y: PAGE_H - (yTop + 7.5),
          xScale: 2.20,
          yScale: 2.20,
          color: legend.color,
        });
      }
    }
    return yTop + 21;
  };

  const flowLines = (
    lines: string[],
    x: number,
    font: PDFFont,
    size: number,
    color: RGB,
    lineHeight: number,
  ): void => {
    const baselineOffset = size * 1.03;
    for (const line of lines) {
      if (top + lineHeight > CONTENT_BOTTOM + 3) addContinuationPage();
      if (line) {
        drawText(page, line, {
          x,
          baseline: top + baselineOffset,
          size,
          font,
          color,
        });
      }
      top += lineHeight;
    }
  };

  const drawNarrativeSection = (title: string, body: string, placeholder: string): void => {
    top += 22;
    ensureSpace(21 + 34);
    top = sectionHeading(title, top);
    const trimmed = body.trim();
    if (trimmed) {
      const lines = wrapText(trimmed, fonts.regular, 9.5, CONTENT_W);
      flowLines(lines, MARGIN, fonts.regular, 9.5, C.text, 14.2);
    } else {
      drawText(page, placeholder, {
        x: MARGIN,
        baseline: top + 9.8,
        size: 9.4,
        font: fonts.regular,
        color: C.faint,
      });
      top += 16;
    }
  };

  // Light cover: white page with a soft warm glow in the corner, matching the app cards.
  page.drawEllipse({
    x: PAGE_W + 24,
    y: PAGE_H + 8,
    xScale: 195,
    yScale: 118,
    color: C.brandBright,
    opacity: 0.09,
  });
  page.drawEllipse({
    x: PAGE_W - 86,
    y: PAGE_H + 4,
    xScale: 105,
    yScale: 78,
    color: C.gold,
    opacity: 0.06,
  });

  const markSize = 22;
  drawAppMark(page, MARGIN, 20, markSize);
  const kicker = 'Weekly store report';
  const kickerX = MARGIN + markSize + 8;
  drawText(page, kicker, {
    x: kickerX,
    baseline: 35.4,
    size: 8.1,
    font: fonts.bold,
    color: C.brandText,
  });
  if (isProvisional) {
    const kickerWidth = textWidth(kicker, fonts.bold, 8.1);
    const badgeText = 'Provisional report';
    const badgeW = textWidth(badgeText, fonts.bold, 7) + 16;
    const badgeX = kickerX + kickerWidth + 10;
    topRoundRect(page, badgeX, 25, badgeW, 14.5, 7.25, C.brandSoft, C.brand, 0.65);
    drawText(page, badgeText, {
      x: badgeX + badgeW / 2,
      baseline: 34.9,
      size: 7,
      font: fonts.bold,
      color: C.brandText,
      align: 'center',
    });
  }
  const storeSize = fitTextSize(storeName, fonts.bold, 24, 338, 14);
  drawText(page, truncateToWidth(storeName, fonts.bold, storeSize, 338), {
    x: MARGIN,
    baseline: 68,
    size: storeSize,
    font: fonts.bold,
    color: C.ink,
  });
  drawText(page, weekLabel, {
    x: MARGIN,
    baseline: 89,
    size: 10.4,
    font: fonts.regular,
    color: C.muted,
  });

  const rightX = PAGE_W - MARGIN;
  const managerLabel = managerName || '—';
  const managerSize = fitTextSize(managerLabel, fonts.bold, 11.2, 170, 8.5);
  drawText(page, 'Prepared by', {
    x: rightX,
    baseline: 31,
    size: 7.3,
    font: fonts.bold,
    color: C.muted,
    align: 'right',
  });
  drawText(page, truncateToWidth(managerLabel, fonts.bold, managerSize, 170), {
    x: rightX,
    baseline: 48,
    size: managerSize,
    font: fonts.bold,
    color: C.ink,
    align: 'right',
  });
  drawText(page, 'Generated', {
    x: rightX,
    baseline: 68,
    size: 7.3,
    font: fonts.bold,
    color: C.muted,
    align: 'right',
  });
  drawText(page, formatPdfGenerated(now), {
    x: rightX,
    baseline: 85,
    size: 9,
    font: fonts.regular,
    color: C.inkSoft,
    align: 'right',
  });
  hLine(page, MARGIN, PAGE_W - MARGIN, 116, 0.6, C.line);

  const kpiLabelTop = showcase ? 172 : 140;
  if (showcase) {
    const bannerTop = 130;
    const bannerHeight = 28;
    const bannerText =
      'This report has been generated with no data. As a showcase, all sections are visible.';
    topRoundRect(page, MARGIN, bannerTop, CONTENT_W, bannerHeight, 10, C.brandSoft, C.brand, 0.65);
    drawText(page, bannerText, {
      x: MARGIN + 12,
      baseline: bannerTop + 17.5,
      size: fitTextSize(bannerText, fonts.bold, 8.5, CONTENT_W - 24, 7.2),
      font: fonts.bold,
      color: C.brandText,
    });
  }
  page.drawEllipse({
    x: MARGIN + 3,
    y: PAGE_H - (kpiLabelTop + 3.8),
    xScale: 2.2,
    yScale: 2.2,
    color: C.brand,
  });
  drawText(page, 'Performance overview', {
    x: MARGIN + 10,
    baseline: kpiLabelTop + 6.2,
    size: 8.6,
    font: fonts.bold,
    color: C.muted,
  });
  drawText(page, `${summary.recordedDays} of 7 days recorded`, {
    x: PAGE_W - MARGIN,
    baseline: kpiLabelTop + 6.2,
    size: 8.2,
    font: fonts.regular,
    color: C.faint,
    align: 'right',
  });

  interface KpiCard {
    label: string;
    value: string;
    featured?: boolean;
    /** Optional secondary figure shown on the right of the value line. */
    sideValue?: string;
    sideMuted?: boolean;
    sideColor?: RGB;
  }
  const dash = (value: string): string => (hasData ? value : '—');
  const cards: KpiCard[] = [
    {
      label: 'Total weekly takings',
      value: summary.totalTakings !== null ? formatPdfMoney(summary.totalTakings, currency) : '—',
      featured: true,
    },
    { label: 'Refunds', value: dash(formatPdfMoney(summary.totalRefunds, currency)) },
    { label: 'Total orders', value: dash(formatPdfInt(summary.totalTransactions)) },
    {
      label: 'AOV',
      value: summary.averageOrderValue === null ? '—' : dash(formatPdfMoney(summary.averageOrderValue, currency)),
    },
    {
      label: 'Labour hours',
      value: summary.totalLaborHours === null ? '—' : dash(formatPdfHours(summary.totalLaborHours)),
      sideValue:
        summary.labourCostPct !== null
          ? formatPdfPercent(summary.labourCostPct / 100)
          : 'Not available',
      sideMuted: summary.labourCostPct === null,
      sideColor:
        summary.labourCostPct === null
          ? C.faint
          : summary.labourCostPct > 21
            ? C.danger
            : summary.labourCostPct < 21
              ? C.positive
              : C.muted,
    },
    {
      label: 'Sales / labour hour',
      value:
        summary.salesPerLaborHour === null
          ? '—'
          : dash(formatPdfMoney(summary.salesPerLaborHour, currency)),
    },
  ];

  const kpiGapX = 10;
  const kpiGapY = 8;
  const cardW = (CONTENT_W - kpiGapX * 2) / 3;
  const cardH = 50;
  const kpiTop = kpiLabelTop + 20;

  cards.forEach((card, index) => {
    const column = index % 3;
    const row = Math.floor(index / 3);
    const x = MARGIN + column * (cardW + kpiGapX);
    const yTop = kpiTop + row * (cardH + kpiGapY);

    if (card.featured) {
      topRoundRect(page, x, yTop, cardW, cardH, 11, C.ink);
    } else {
      topRoundRect(page, x, yTop, cardW, cardH, 11, C.white, C.line, 0.8);
    }

    const labelColor = card.featured ? C.onDarkMuted : C.muted;
    const valueColor = card.featured ? C.white : card.value === '—' ? C.faint : C.ink;
    drawText(page, card.label, {
      x: x + 13,
      baseline: yTop + 17,
      size: fitTextSize(card.label, fonts.bold, 7.2, cardW - 26, 5.8),
      font: fonts.bold,
      color: labelColor,
    });
    let valueMaxWidth = cardW - 26;
    if (card.sideValue !== undefined) {
      const sideFont = card.sideMuted ? fonts.regular : fonts.bold;
      const sideMaxWidth = card.sideMuted ? 58 : 52;
      const sideSize = Math.min(
        fitTextSize(card.sideValue, sideFont, card.sideMuted ? 8.2 : 10.5, sideMaxWidth, 6.5),
        10.5,
      );
      const sideWidth = Math.min(
        textWidth(card.sideValue, sideFont, sideSize),
        sideMaxWidth,
      );
      valueMaxWidth = Math.max(30, cardW - 26 - sideWidth - 6);
      drawText(page, card.sideValue, {
        x: x + cardW - 13,
        baseline: yTop + 38,
        size: sideSize,
        font: sideFont,
        color: card.sideColor ?? (card.sideMuted ? C.faint : C.brandText),
        align: 'right',
      });
    }
    const valueSize = fitTextSize(card.value, fonts.bold, 16, valueMaxWidth, 9.5);
    drawText(page, card.value, {
      x: x + 13,
      baseline: yTop + 38,
      size: valueSize,
      font: fonts.bold,
      color: valueColor,
    });
  });

  top = kpiTop + cardH * 2 + kpiGapY; // bottom of the 3 x 2 KPI grid

  {
    top += 24;
    const headerH = 23;
    const rowH = 21;
    const totalH = 22;
    const tableH = headerH + rowH * 7 + totalH;
    ensureSpace(21 + tableH);
    top = sectionHeading('Daily performance', top);
    const start = top;

    interface Column {
      label: string;
      width: number;
      align: 'left' | 'right';
    }
    const columns: Column[] = [
      { label: 'Day', width: 90, align: 'left' },
      { label: 'Takings', width: 110, align: 'right' },
      { label: 'AOV', width: 100, align: 'right' },
      { label: 'Orders', width: 75, align: 'right' },
      { label: 'Refunds', width: 75, align: 'right' },
      { label: 'Labour h', width: 65.28, align: 'right' },
    ];
    const edges: Array<{ x: number; width: number; align: 'left' | 'right' }> = [];
    let cursorX = MARGIN;
    for (const column of columns) {
      edges.push({ x: cursorX, width: column.width, align: column.align });
      cursorX += column.width;
    }

    topRoundRect(page, MARGIN, start, CONTENT_W, headerH, 7, C.lineSoft, C.line, 0.75);
    columns.forEach((column, index) => {
      const edge = edges[index];
      const size = fitTextSize(column.label, fonts.bold, 7.1, edge.width - 12, 5.6);
      drawText(page, column.label, {
        x: column.align === 'left' ? edge.x + 10 : edge.x + edge.width - 7,
        baseline: start + 14.2,
        size,
        font: fonts.bold,
        color: C.muted,
        align: column.align === 'left' ? 'left' : 'right',
      });
    });

    const drawRow = (
      yTop: number,
      height: number,
      values: string[],
      opts: { fill?: RGB; bold?: boolean; color?: RGB; fixedColor?: RGB },
    ): void => {
      if (opts.fill) topRect(page, MARGIN, yTop, CONTENT_W, height, opts.fill);
      hLine(page, MARGIN, PAGE_W - MARGIN, yTop + height - 0.6, 0.6, C.line);
      const font = opts.bold ? fonts.bold : fonts.regular;
      const baseSize = opts.bold ? 8.4 : 8.2;
      const baseline = yTop + height / 2 + baseSize * 0.35;
      values.forEach((value, index) => {
        const column = columns[index];
        const edge = edges[index];
        const color = opts.fixedColor ?? opts.color ?? (value === '—' ? C.faint : C.text);
        const maxWidth = edge.width - (column.align === 'left' ? 18 : 15);
        const size = fitTextSize(value, font, baseSize, maxWidth, 5.8);
        drawText(page, value, {
          x: column.align === 'left' ? edge.x + 10 : edge.x + edge.width - 7,
          baseline,
          size,
          font,
          color,
          align: column.align === 'left' ? 'left' : 'right',
        });
      });
    };

    const formatRow = (date: string, entry: DailyEntry | null): string[] => {
      const dayLabel = formatPdfDay(date);
      if (!entry) return [dayLabel, '—', '—', '—', '—', '—'];
      const aov = entry.transactions > 0 ? entry.grossSales / entry.transactions : null;
      const refundTotal = totalRefundAmount(entry.refunds);
      return [
        dayLabel,
        formatPdfMoney(entry.grossSales, currency),
        aov === null ? '—' : formatPdfMoney(aov, currency),
        formatPdfInt(entry.transactions),
        refundTotal > 0 ? formatPdfMoney(refundTotal, currency) : '—',
        entry.laborHours === null ? '—' : formatPdfHours(entry.laborHours),
      ];
    };

    let y = start + headerH;
    summary.days.forEach((day, index) => {
      const isBest =
        summary.bestDay !== null && hasData && summary.bestDay.date === day.date && day.entry !== null;
      const fill = isBest ? C.brandSoft : index % 2 === 1 ? C.panel : undefined;
      const values = formatRow(day.date, day.entry);
      const baseBaseline = y + rowH / 2 + 8.2 * 0.35;

      if (isBest) {
        topRect(page, MARGIN, y, 2.5, rowH, C.brand);
        drawRow(y, rowH, values, { fill });
        drawText(page, values[0], {
          x: MARGIN + 10,
          baseline: baseBaseline,
          size: fitTextSize(values[0], fonts.bold, 8.2, columns[0].width - 18, 5.8),
          font: fonts.bold,
          color: C.brandText,
        });
        drawText(page, values[1], {
          x: edges[1].x + edges[1].width - 7,
          baseline: baseBaseline,
          size: fitTextSize(values[1], fonts.bold, 8.2, edges[1].width - 15, 5.8),
          font: fonts.bold,
          color: C.ink,
          align: 'right',
        });
      } else {
        drawRow(y, rowH, values, { fill, color: day.entry === null ? C.faint : C.text });
        if (day.entry !== null) {
          drawText(page, values[1], {
            x: edges[1].x + edges[1].width - 7,
            baseline: baseBaseline,
            size: fitTextSize(values[1], fonts.bold, 8.2, edges[1].width - 15, 5.8),
            font: fonts.bold,
            color: C.ink,
            align: 'right',
          });
        }
      }
      y += rowH;
    });

    const totals = [
      'Total',
      dash(formatPdfMoney(summary.totalGross, currency)),
      summary.averageOrderValue === null ? '—' : dash(formatPdfMoney(summary.averageOrderValue, currency)),
      dash(formatPdfInt(summary.totalTransactions)),
      dash(formatPdfMoney(summary.totalRefunds, currency)),
      summary.totalLaborHours === null ? '—' : dash(formatPdfHours(summary.totalLaborHours)),
    ];
    drawRow(y, totalH, totals, { fill: C.lineSoft, bold: true, fixedColor: C.ink });
    top = start + tableH;
  }

  top += 24;
  ensureSpace(21 + 126);
  top = sectionHeading(
    'Takings by day',
    top,
    summary.bestDay && hasData ? { label: 'Best day', color: C.ink } : undefined,
  );

  {
    const plotLeft = MARGIN + 4;
    const plotRight = PAGE_W - MARGIN - 4;
    const plotWidth = plotRight - plotLeft;
    const plotHeight = 108;
    const plotTop = top;
    const baseline = plotTop + plotHeight;

    for (let step = 0; step <= 4; step += 1) {
      const y = plotTop + (plotHeight * step) / 4;
      hLine(
        page,
        plotLeft,
        plotRight,
        y - (step === 4 ? 0.4 : 0.25),
        step === 4 ? 0.8 : 0.5,
        step === 4 ? C.line : C.lineSoft,
      );
    }

    const grossValues = summary.days.map((day) => (day.entry ? day.entry.grossSales : 0));
    const maxGross = Math.max(0, ...grossValues);
    const scaleMax = maxGross > 0 ? maxGross * 1.16 : 1;
    const slotWidth = plotWidth / 7;
    const barWidth = Math.min(26, slotWidth * 0.46);

    summary.days.forEach((day, index) => {
      const center = plotLeft + slotWidth * (index + 0.5);
      const label = formatPdfDayCompact(day.date);
      const isBest =
        summary.bestDay !== null && hasData && day.entry !== null && summary.bestDay.date === day.date;

      if (!day.entry) {
        topRect(page, center - 4, baseline - 1, 8, 1.4, C.line);
        drawText(page, label, {
          x: center,
          baseline: baseline + 15,
          size: 7.6,
          font: fonts.regular,
          color: C.faint,
          align: 'center',
        });
        return;
      }

      const gross = day.entry.grossSales;
      const barHeight = gross > 0 ? Math.max(2.5, (gross / scaleMax) * plotHeight) : 2;
      const barTop = baseline - barHeight;
      const barColor = isBest ? C.ink : gross > 0 ? C.brand : C.faint;
      page.drawRectangle({
        x: center - barWidth / 2,
        y: PAGE_H - baseline,
        width: barWidth,
        height: barHeight,
        color: barColor,
        rx: 3,
        ry: 3,
      });

      drawText(page, formatPdfCompactMoney(gross, currency), {
        x: center,
        baseline: barTop - 6,
        size: 7.2,
        font: fonts.bold,
        color: isBest ? C.brandText : C.inkSoft,
        align: 'center',
      });
      drawText(page, label, {
        x: center,
        baseline: baseline + 15,
        size: 7.6,
        font: isBest ? fonts.bold : fonts.regular,
        color: isBest ? C.brandText : C.muted,
        align: 'center',
      });
    });
  }
  top += 126;

  top += 22;
  ensureSpace(21 + 80);
  top = sectionHeading('Cash reconciliation', top);

  {
    const postOfficeEnabled = data.settings.postOfficeEnabled;
    const g4sEnabled = data.settings.g4sEnabled;
    const hasCashRows =
      missingCashDates.length > 0 ||
      summary.days.some(
        (day) =>
          day.entry !== null &&
          (day.entry.expectedCash !== null ||
            day.entry.actualCash !== null ||
            (postOfficeEnabled && day.entry.postOfficeDeposit !== null)),
      );

    const formatSignedMoney = (value: number | null): string =>
      value === null ? '—' : `${value > 0 ? '+' : ''}${formatPdfMoney(value, currency)}`;
    const varianceColor = (value: number | null): RGB =>
      value === null ? C.faint : value > 0 ? C.positive : value < 0 ? C.danger : C.muted;

    if (hasCashRows) {
      const columns = [
        { label: 'Day', width: 100, align: 'left' as const },
        { label: 'Expected cash', width: 140, align: 'right' as const },
        { label: 'Actual cash', width: 140, align: 'right' as const },
        { label: 'Over / short', width: 135.28, align: 'right' as const },
      ];
      const edges: Array<{ x: number; width: number; align: 'left' | 'right' }> = [];
      let cx = MARGIN;
      for (const col of columns) {
        edges.push({ x: cx, width: col.width, align: col.align });
        cx += col.width;
      }
      const headerH = 23;
      const rowH = 20;
      const totalH = 22;

      topRoundRect(page, MARGIN, top, CONTENT_W, headerH, 7, C.lineSoft, C.line, 0.75);
      columns.forEach((col, index) => {
        const edge = edges[index];
        drawText(page, col.label, {
          x: col.align === 'left' ? edge.x + 9 : edge.x + edge.width - 8,
          baseline: top + 14.2,
          size: fitTextSize(col.label, fonts.bold, 7.1, edge.width - 12, 5.6),
          font: fonts.bold,
          color: C.muted,
          align: col.align,
        });
      });
      top += headerH;

      summary.days.forEach((day, index) => {
        if (top + rowH > CONTENT_BOTTOM) addContinuationPage();
        const entry = day.entry;
        const expected = entry?.expectedCash ?? null;
        const actual = entry?.actualCash ?? null;
        const variance = expected !== null && actual !== null ? actual - expected : null;
        const missingReconciliation =
          entry !== null &&
          entry.grossSales > 0 &&
          (expected === null || actual === null);
        if (missingReconciliation) {
          topRect(page, MARGIN, top, CONTENT_W, rowH, C.warnSoft);
          topRect(page, MARGIN, top, 2.5, rowH, C.warn);
        } else if (index % 2 === 1) {
          topRect(page, MARGIN, top, CONTENT_W, rowH, C.panel);
        }
        hLine(page, MARGIN, PAGE_W - MARGIN, top + rowH - 0.6, 0.6, C.line);
        const baseline = top + rowH / 2 + 8.1 * 0.35;

        const values: Array<{ text: string; color: RGB; align: 'left' | 'right'; bold?: boolean }> = [
          {
            text: formatPdfDay(day.date),
            color: entry === null ? C.faint : C.ink,
            align: 'left',
            bold: entry !== null,
          },
          {
            text: expected === null ? '—' : formatPdfMoney(expected, currency),
            color: expected === null ? (missingReconciliation ? C.warn : C.faint) : C.text,
            align: 'right',
          },
          {
            text: actual === null ? '—' : formatPdfMoney(actual, currency),
            color: actual === null ? (missingReconciliation ? C.warn : C.faint) : C.text,
            align: 'right',
          },
          {
            text: formatSignedMoney(variance),
            color: varianceColor(variance),
            align: 'right',
            bold: variance !== null,
          },
        ];
        values.forEach((value, colIndex) => {
          const edge = edges[colIndex];
          const font = value.bold ? fonts.bold : fonts.regular;
          const maxWidth = edge.width - (colIndex === 0 ? 18 : 15);
          const size = fitTextSize(value.text, font, 8.1, maxWidth, 5.8);
          drawText(page, value.text, {
            x: value.align === 'left' ? edge.x + 9 : edge.x + edge.width - 8,
            baseline,
            size,
            font,
            color: value.color,
            align: value.align,
          });
        });
        top += rowH;
      });

      if (top + totalH > CONTENT_BOTTOM) addContinuationPage();
      topRect(page, MARGIN, top, CONTENT_W, totalH, C.lineSoft);
      const totals = [
        'Total',
        summary.expectedCashTotal === null ? '—' : formatPdfMoney(summary.expectedCashTotal, currency),
        summary.actualCashTotal === null ? '—' : formatPdfMoney(summary.actualCashTotal, currency),
        missingCashDates.length > 0 ? '—' : formatSignedMoney(summary.cashVarianceTotal),
      ];
      const totalBaseline = top + totalH / 2 + 8.3 * 0.35;
      totals.forEach((value, colIndex) => {
        const edge = edges[colIndex];
        const maxWidth = edge.width - (colIndex === 0 ? 18 : 15);
        const size = fitTextSize(value, fonts.bold, 8.3, maxWidth, 5.8);
        drawText(page, value, {
          x: colIndex === 0 ? edge.x + 9 : edge.x + edge.width - 8,
          baseline: totalBaseline,
          size,
          font: fonts.bold,
          color:
            colIndex === 3
              ? missingCashDates.length > 0
                ? C.muted
                : varianceColor(summary.cashVarianceTotal)
              : C.ink,
          align: colIndex === 0 ? 'left' : 'right',
        });
      });
      top += totalH;

      if (missingCashDates.length > 0) {
        top += 8;
        ensureSpace(4 + missingCashDates.length * 12.5 + 4);
        for (const date of missingCashDates) {
          drawText(page, `${formatPdfDay(date)} — cash reconciliation missing (expected on definitive report).`, {
            x: MARGIN + 4,
            baseline: top + 8.6,
            size: 8.2,
            font: fonts.regular,
            color: C.warn,
          });
          top += 12.5;
        }
        top += 4;
      }
    } else if (!g4sEnabled || summary.g4sCollection === null) {
      drawText(page, 'No cash reconciliation recorded this week.', {
        x: MARGIN,
        baseline: top + 9.8,
        size: 9.4,
        font: fonts.regular,
        color: C.faint,
      });
      top += 16;
    }

    const collection = summary.g4sCollection;
    if (g4sEnabled || collection !== null) {
      top += hasCashRows || collection === null ? 12 : 0;
      if (collection === null) {
        const stripH = 27;
        if (top + stripH > CONTENT_BOTTOM) addContinuationPage();
        topRoundRect(page, MARGIN, top, CONTENT_W, stripH, 10, C.white, C.line, 0.8);
        drawText(page, 'G4S weekly collection', {
          x: MARGIN + 12,
          baseline: top + 16.5,
          size: 8.4,
          font: fonts.bold,
          color: C.muted,
        });
        drawText(page, 'Not recorded', {
          x: PAGE_W - MARGIN - 12,
          baseline: top + 16.5,
          size: 8.2,
          font: fonts.regular,
          color: C.faint,
          align: 'right',
        });
        top += stripH;
      } else {
        const stripH = 50;
        if (top + stripH > CONTENT_BOTTOM) addContinuationPage();
        topRoundRect(page, MARGIN, top, CONTENT_W, stripH, 11, C.white, C.line, 0.8);
        const thumbSize = 38;
        const thumbX = PAGE_W - MARGIN - 10 - thumbSize;
        const thumbTop = top + (stripH - thumbSize) / 2;
        const collectionExpired =
          collection.receiptId !== null &&
          isAttachmentExpired(collection.date || summary.weekStart, today);
        const image =
          collection.receiptId !== null ? embeddedReceipts.get(collection.receiptId) ?? null : null;
        let thumbLinkRect = { x: thumbX, top: thumbTop, width: thumbSize, height: thumbSize };
        if (image) {
          const scale = Math.min(thumbSize / image.width, thumbSize / image.height);
          const drawW = image.width * scale;
          const drawH = image.height * scale;
          const ix = thumbX + (thumbSize - drawW) / 2;
          const iy = thumbTop + (thumbSize - drawH) / 2;
          page.drawImage(image, {
            x: ix,
            y: PAGE_H - iy - drawH,
            width: drawW,
            height: drawH,
          });
          page.drawRectangle({
            x: ix,
            y: PAGE_H - iy - drawH,
            width: drawW,
            height: drawH,
            borderColor: C.line,
            borderWidth: 0.6,
          });
          thumbLinkRect = { x: ix, top: iy, width: drawW, height: drawH };
        } else {
          topRoundRect(page, thumbX, thumbTop, thumbSize, thumbSize, 5, C.white, C.line, 0.75);
          const label = collectionExpired ? '14 weeks+ deleted' : 'Receipt missing';
          const msgSize = fitTextSize(label, fonts.regular, 5.4, thumbSize - 6, 4.4);
          drawText(page, label, {
            x: thumbX + thumbSize / 2,
            baseline: thumbTop + thumbSize / 2 + msgSize / 3,
            size: msgSize,
            font: fonts.regular,
            color: C.muted,
            align: 'center',
          });
        }
        g4sReceiptLink = { page, ...thumbLinkRect };
        drawText(page, 'G4S weekly collection', {
          x: MARGIN + 12,
          baseline: top + 14.5,
          size: 6.8,
          font: fonts.bold,
          color: C.muted,
        });
        const hasDate = collection.date.trim() !== '';
        const dateText = hasDate ? formatPdfDay(collection.date) : 'Date not recorded';
        drawText(page, dateText, {
          x: MARGIN + 12,
          baseline: top + 33,
          size: 9.2,
          font: fonts.bold,
          color: hasDate ? C.inkSoft : C.faint,
        });
        const amountText = collection.amount === null ? '—' : formatPdfMoney(collection.amount, currency);
        const amountMax = Math.max(60, thumbX - 18 - (MARGIN + 140));
        const amountSize = fitTextSize(amountText, fonts.bold, 15, amountMax, 9);
        drawText(page, amountText, {
          x: thumbX - 12,
          baseline: top + 34,
          size: amountSize,
          font: fonts.bold,
          color: collection.amount === null ? C.faint : C.ink,
          align: 'right',
        });
        top += stripH;
      }
    }
  }

  if (data.settings.postOfficeEnabled) {
    const deposits = summary.days
      .filter(
        (day): day is { date: string; entry: DailyEntry & { postOfficeDeposit: number } } =>
          day.entry !== null && day.entry.postOfficeDeposit !== null,
      )
      .map((day) => ({ date: day.date, amount: day.entry.postOfficeDeposit }));
    if (deposits.length > 0) {
      const gap = 8;
      const cols = Math.min(4, deposits.length);
      const rows = Math.ceil(deposits.length / cols);
      const cardW = (CONTENT_W - gap * (cols - 1)) / cols;
      const cardH = 44;
      const totalRowH = 26;
      const blockH = rows * cardH + (rows - 1) * gap + 10 + totalRowH;
      top += 22;
      ensureSpace(21 + blockH);
      top = sectionHeading('Post Office Deposits', top);
      const gridTop = top;
      deposits.forEach((deposit, index) => {
        const row = Math.floor(index / cols);
        const col = index % cols;
        const x = MARGIN + col * (cardW + gap);
        const y = gridTop + row * (cardH + gap);
        topRoundRect(page, x, y, cardW, cardH, 10, C.white, C.line, 0.8);
        const dateLabel = formatPdfDay(deposit.date);
        drawText(page, dateLabel, {
          x: x + 10,
          baseline: y + 15,
          size: fitTextSize(dateLabel, fonts.bold, 6.9, cardW - 20, 5.2),
          font: fonts.bold,
          color: C.muted,
        });
        const amountText = formatPdfMoney(deposit.amount, currency);
        drawText(page, amountText, {
          x: x + 10,
          baseline: y + 31,
          size: fitTextSize(amountText, fonts.bold, 13, cardW - 20, 8),
          font: fonts.bold,
          color: deposit.amount > 0 ? C.ink : C.faint,
        });
      });
      top = gridTop + rows * cardH + (rows - 1) * gap + 10;
      topRoundRect(page, MARGIN, top, CONTENT_W, totalRowH, 10, C.panel, C.line, 0.8);
      drawText(page, 'Total Post Office deposits', {
        x: MARGIN + 12,
        baseline: top + 16.8,
        size: 7.4,
        font: fonts.bold,
        color: C.muted,
      });
      const totalText =
        summary.totalPostOfficeDeposits === null
          ? '—'
          : formatPdfMoney(summary.totalPostOfficeDeposits, currency);
      drawText(page, totalText, {
        x: PAGE_W - MARGIN - 12,
        baseline: top + 17,
        size: fitTextSize(totalText, fonts.bold, 11.5, 180, 8),
        font: fonts.bold,
        color: C.ink,
        align: 'right',
      });
      top += totalRowH;
    }
  }

  top += 22;
  ensureSpace(21 + 66);
  top = sectionHeading('Takings compared with recent weeks', top);

  {
    const diffText = (diff: number | null, pct: number | null): string => {
      if (diff === null) return '—';
      const money = `${diff > 0 ? '+' : ''}${formatPdfMoney(diff, currency)}`;
      if (pct === null) return money;
      return `${money} (${pct > 0 ? '+' : ''}${pct.toFixed(1)}%)`;
    };
    const comp = comparison;
    const cardsCmp: Array<{
      label: string;
      value: string;
      delta: string;
      deltaPositive: boolean | null;
      sub: string;
    }> = [
      {
        label: 'VS LAST WEEK',
        value: comp.lastWeek.total === null ? '—' : formatPdfMoney(comp.lastWeek.total, currency),
        delta: diffText(comp.lastWeek.diff, comp.lastWeek.pct),
        deltaPositive: comp.lastWeek.diff === null ? null : comp.lastWeek.diff >= 0,
        sub: comp.lastWeek.total === null ? 'No last-week data' : 'Last week total',
      },
      {
        label: 'LAST 4 WEEKS AVG',
        value: comp.last4Weeks.average === null ? '—' : formatPdfMoney(comp.last4Weeks.average, currency),
        delta: diffText(comp.last4Weeks.diff, comp.last4Weeks.pct),
        deltaPositive: comp.last4Weeks.diff === null ? null : comp.last4Weeks.diff >= 0,
        sub: `Includes this week · ${comp.last4Weeks.weeksCount} of 4 weeks recorded`,
      },
      {
        label: 'LAST 13 WEEKS AVG',
        value: comp.last13Weeks.average === null ? '—' : formatPdfMoney(comp.last13Weeks.average, currency),
        delta: diffText(comp.last13Weeks.diff, comp.last13Weeks.pct),
        deltaPositive: comp.last13Weeks.diff === null ? null : comp.last13Weeks.diff >= 0,
        sub: `Including this week · ${comp.last13Weeks.weeksCount} of 13 weeks recorded`,
      },
    ];

    const gap = 8;
    const cmpW = (CONTENT_W - gap * 2) / 3;
    const cmpH = 66;
    cardsCmp.forEach((card, index) => {
      const x = MARGIN + index * (cmpW + gap);
      topRoundRect(page, x, top, cmpW, cmpH, 11, C.white, C.line, 0.8);
      drawText(page, card.label, {
        x: x + 12,
        baseline: top + 15,
        size: fitTextSize(card.label, fonts.bold, 7.1, cmpW - 24, 5.4),
        font: fonts.bold,
        color: C.muted,
      });
      drawText(page, card.value, {
        x: x + 12,
        baseline: top + 32.5,
        size: fitTextSize(card.value, fonts.bold, 13.5, cmpW - 24, 8.5),
        font: fonts.bold,
        color: card.value === '—' ? C.faint : C.ink,
      });
      drawText(page, card.delta, {
        x: x + 12,
        baseline: top + 46,
        size: fitTextSize(card.delta, fonts.bold, 8.6, cmpW - 24, 6.2),
        font: fonts.bold,
        color:
          card.deltaPositive === null
            ? C.faint
            : card.deltaPositive
              ? C.positive
              : C.danger,
      });
      drawText(page, card.sub, {
        x: x + 12,
        baseline: top + 58,
        size: fitTextSize(card.sub, fonts.regular, 6.9, cmpW - 24, 5.4),
        font: fonts.regular,
        color: C.faint,
      });
    });
    top += cmpH;
  }

  const highlightItems: string[] = [];
  if (hasData) {
    if (summary.bestDay) {
      highlightItems.push(
        `Best day: ${formatPdfDayLong(summary.bestDay.date)} with ${formatPdfMoney(summary.bestDay.grossSales, currency)} in takings.`,
      );
    }
    if (summary.refunds.count > 0) {
      highlightItems.push(
        `Refunds logged: ${formatPdfMoney(summary.totalRefunds, currency)} across ${summary.refunds.count} refund${summary.refunds.count === 1 ? '' : 's'}.`,
      );
    }
    const sicknessCount = sicknessEntries.length + (sicknessEntries.length === 0 && sicknessLegacy ? 1 : 0);
    if (sicknessCount > 0) {
      highlightItems.push(
        `Sickness: ${sicknessCount} ${sicknessCount === 1 ? 'absence' : 'absences'}.`,
      );
    }
    if (maintenance.length > 0) {
      highlightItems.push(
        `Outstanding maintenance: ${maintenance.length} ${maintenance.length === 1 ? 'ticket' : 'tickets'}.`,
      );
    }
    if (incidences.length > 0) {
      highlightItems.push(`Incidences: ${incidences.length} recorded.`);
    }
    if (staffEntries.length > 0) {
      highlightItems.push(
        `Staff updates: ${staffEntries.length} ${staffEntries.length === 1 ? 'note' : 'notes'}.`,
      );
    }
    const missing =
      summary.missingDays.length > 0
        ? ` Missing: ${summary.missingDays.map((date) => formatPdfDayCompact(date)).join(', ')}.`
        : '';
    highlightItems.push(`Days recorded: ${summary.recordedDays} of 7.${missing}`);
  }

  if (highlightItems.length > 0) {
    const fontSize = 9;
    const lineHeight = 13.6;
    const padX = 15;
    const padTop = 12;
    const padBottom = 12;
    const bulletGap = 4;
    const bulletIndent = 15;
    const textWidth = CONTENT_W - padX * 2 - bulletIndent;
    const wrapped = highlightItems.map((item) => wrapText(item, fonts.regular, fontSize, textWidth));
    const textHeight =
      wrapped.reduce((sum, lines) => sum + lines.length * lineHeight, 0) +
      Math.max(0, wrapped.length - 1) * bulletGap;
    const panelHeight = padTop + textHeight + padBottom - 3;

    top += 22;
    ensureSpace(21 + panelHeight);
    top = sectionHeading('Week in review', top);
    topRoundRect(page, MARGIN, top, CONTENT_W, panelHeight, 12, C.panel, C.line, 0.8);
    let cursor = top + padTop;
    wrapped.forEach((lines, index) => {
      page.drawEllipse({
        x: MARGIN + padX + 2.5,
        y: PAGE_H - (cursor + 7.4),
        xScale: 1.7,
        yScale: 1.7,
        color: C.brand,
      });
      lines.forEach((line, lineIndex) => {
        drawText(page, line, {
          x: MARGIN + padX + bulletIndent,
          baseline: cursor + lineIndex * lineHeight + 9.5,
          size: fontSize,
          font: fonts.regular,
          color: C.text,
        });
      });
      cursor += lines.length * lineHeight + (index < wrapped.length - 1 ? bulletGap : 0);
    });
    top += panelHeight;
  }

  // Reasons, Highlights and Road works start on a fresh page after Week in review.
  addContinuationPage();

  let comparisonLabel: string;
  if (comparison.lastWeek.total === null || comparison.current === null) {
    comparisonLabel = 'No previous-week data';
  } else if (comparison.lastWeek.total === 0) {
    comparisonLabel = 'Previous week had no takings';
  } else if (comparison.lastWeek.pct !== null) {
    comparisonLabel = `Takings ${comparison.lastWeek.pct >= 0 ? 'up' : 'down'} ${Math.abs(comparison.lastWeek.pct).toFixed(1)}% vs previous week`;
  } else {
    comparisonLabel = 'Previous week comparison';
  }

  top += 22;
  ensureSpace(21 + 34);
  top = sectionHeading('Reasons for being up or down vs previous week', top, { label: comparisonLabel });
  if (hasReasons) {
    flowLines(wrapText(report!.reasons.trim(), fonts.regular, 9.5, CONTENT_W), MARGIN, fonts.regular, 9.5, C.text, 14.2);
  } else {
    drawText(page, 'None recorded.', {
      x: MARGIN,
      baseline: top + 9.8,
      size: 9.4,
      font: fonts.regular,
      color: C.faint,
    });
    top += 16;
  }

  drawNarrativeSection(
    'Highlights from last week',
    report?.highlights ?? '',
    'None recorded.',
  );
  drawNarrativeSection(
    'Road works & other issues affecting performance',
    report?.roadworks ?? '',
    'None recorded.',
  );

  // Sickness follows the previous narrative sections and only moves to a new page
  // when its heading and first entry cannot fit in the remaining space.
  // The blank showcase report shows it with a placeholder so every section is represented.
  if (showSickness) {
    top += 22;
    const sicknessBlocks = sicknessEntries.map((item) => {
      const cover = item.coverDetails.trim();
      const coverLines = cover ? wrapText(cover, fonts.regular, 9.2, CONTENT_W - 12) : [];
      const blockHeight =
        26 + (coverLines.length > 0 ? 11 + coverLines.length * 13.2 : 0);
      return { item, coverLines, blockHeight };
    });
    const legacyLines = sicknessLegacy
      ? wrapText(sicknessLegacy, fonts.regular, 9.2, CONTENT_W)
      : [];
    let sicknessHeight = 0;
    if (!hasSickness) {
      sicknessHeight = 16;
    } else {
      for (const block of sicknessBlocks) sicknessHeight += block.blockHeight;
      if (legacyLines.length > 0) {
        sicknessHeight +=
          (sicknessBlocks.length > 0 ? 4 : 0) + 13 + legacyLines.length * 13.4;
      }
    }
    ensureSpace(21 + sicknessHeight);
    top = sectionHeading('Sickness', top);

    if (!hasSickness) {
      drawText(page, 'None recorded.', {
        x: MARGIN,
        baseline: top + 9.8,
        size: 9.4,
        font: fonts.regular,
        color: C.faint,
      });
      top += 16;
    }

    for (const { item, coverLines, blockHeight } of sicknessBlocks) {
      const name = item.employeeName.trim();
      const dateLabel = item.date.trim() !== '' ? formatPdfDay(item.date) : 'Date not recorded';
      if (top + Math.min(blockHeight, 60) > CONTENT_BOTTOM) addContinuationPage();

      const dateWidth = drawText(page, dateLabel, {
        x: MARGIN,
        baseline: top + 9.5,
        size: 8.6,
        font: fonts.bold,
        color: item.date.trim() !== '' ? C.brandText : C.faint,
      });
      const nameText = name || 'Employee not recorded';
      const nameMaxWidth = CONTENT_W - dateWidth - 20;
      const nameSize = fitTextSize(nameText, fonts.bold, 9.4, nameMaxWidth, 6.5);
      drawText(page, truncateToWidth(nameText, fonts.bold, nameSize, nameMaxWidth), {
        x: MARGIN + dateWidth + 12,
        baseline: top + 9.5,
        size: nameSize,
        font: fonts.bold,
        color: name ? C.ink : C.faint,
      });
      top += 16;
      if (coverLines.length > 0) {
        drawText(page, 'How the shift was covered', {
          x: MARGIN + 12,
          baseline: top + 7.2,
          size: 6.6,
          font: fonts.bold,
          color: C.muted,
        });
        top += 11;
        for (const line of coverLines) {
          if (top + 13.2 > CONTENT_BOTTOM) addContinuationPage();
          drawText(page, line, {
            x: MARGIN + 12,
            baseline: top + 9.4,
            size: 9.2,
            font: fonts.regular,
            color: C.text,
          });
          top += 13.2;
        }
      }
      hLine(page, MARGIN, PAGE_W - MARGIN, top + 2.5, 0.5, C.lineSoft);
      top += 10;
    }

    if (legacyLines.length > 0) {
      if (sicknessEntries.length > 0) top += 4;
      ensureSpace(14 + Math.min(legacyLines.length, 3) * 13.4);
      drawText(page, 'Earlier note', {
        x: MARGIN,
        baseline: top + 8.4,
        size: 8.4,
        font: fonts.bold,
        color: C.muted,
      });
      top += 13;
      flowLines(legacyLines, MARGIN, fonts.regular, 9.2, C.text, 13.4);
    }

    // Daily summaries begin on a fresh page after Sickness; if there are no daily
    // notes, Outstanding maintenance already forces the next blank page.
    if (notedDays.length > 0) addContinuationPage();
  }

  if (notedDays.length > 0) {
    const noteLines = notedDays.map(({ date, entry: item }) => {
      const parts = [formatPdfDay(date)];
      if (item.grossSales > 0) {
        parts.push(formatPdfMoney(item.grossSales, currency));
        const aov = item.transactions > 0 ? item.grossSales / item.transactions : null;
        if (aov !== null) parts.push(`${formatPdfMoney(aov, currency)} AOV`);
      }
      return {
        date,
        heading: parts.join('  ·  '),
        lines: wrapText(item.notes.trim(), fonts.regular, 9.2, CONTENT_W),
      };
    });
    const lineHeight = 13.4;
    const labelHeight = 17;
    top += 22;
    const firstNoteHeight = labelHeight + noteLines[0].lines.length * lineHeight + 9 + lineHeight;
    ensureSpace(21 + Math.min(firstNoteHeight, 178));
    top = sectionHeading('Daily summaries & events', top);

    for (const { heading, lines } of noteLines) {
      const groupHeight = labelHeight + lines.length * lineHeight + 9 + lineHeight;
      if (top + groupHeight > CONTENT_BOTTOM && groupHeight <= CONTENT_BOTTOM - 66 - 66) {
        addContinuationPage();
      }
      const headingSize = fitTextSize(heading, fonts.bold, 10.5, CONTENT_W, 7.5);
      drawText(page, truncateToWidth(heading, fonts.bold, headingSize, CONTENT_W), {
        x: MARGIN,
        baseline: top + 10.5,
        size: headingSize,
        font: fonts.bold,
        color: C.brandText,
      });
      top += labelHeight;
      flowLines(lines, MARGIN, fonts.regular, 9.2, C.text, lineHeight);
      top += 9 + lineHeight;
    }
  }

  // Outstanding maintenance only appears when entries exist (or in the blank showcase report).
  if (showMaintenance) {
    addContinuationPage();

    top += 22;
    ensureSpace(21 + 52);
    top = sectionHeading('Outstanding maintenance', top);

  if (maintenance.length === 0) {
    drawText(page, 'No outstanding maintenance.', {
      x: MARGIN,
      baseline: top + 9.8,
      size: 9.4,
      font: fonts.regular,
      color: C.faint,
    });
    top += 16;
  } else {
    const ticketW = 122;
    const detailsX = MARGIN + ticketW;
    const detailsW = CONTENT_W - ticketW;
    const headerH = 22;

    const drawMaintenanceHeader = (): void => {
      topRoundRect(page, MARGIN, top, CONTENT_W, headerH, 7, C.lineSoft, C.line, 0.75);
      drawText(page, 'Ticket no.', {
        x: MARGIN + 9,
        baseline: top + 13.8,
        size: 7.1,
        font: fonts.bold,
        color: C.muted,
      });
      drawText(page, 'Details', {
        x: detailsX + 9,
        baseline: top + 13.8,
        size: 7.1,
        font: fonts.bold,
        color: C.muted,
      });
      top += headerH;
    };

    drawMaintenanceHeader();
    maintenance.forEach((item, index) => {
      const ticket = item.ticket.trim() || '(no ticket number)';
      const details = item.details.trim() || '(no details)';
      const lines = wrapText(details, fonts.regular, 8.7, detailsW - 18);
      const rowH = Math.max(22, 14 + lines.length * 12.6);

      if (top + Math.min(rowH, 60) > CONTENT_BOTTOM) {
        addContinuationPage();
        drawText(page, 'Outstanding maintenance (continued)', {
          x: MARGIN,
          baseline: top + 9,
          size: 9.4,
          font: fonts.bold,
          color: C.inkSoft,
        });
        top += 16;
        drawMaintenanceHeader();
      }
      if (index % 2 === 1) topRect(page, MARGIN, top, CONTENT_W, rowH, C.panel);
      hLine(page, MARGIN, PAGE_W - MARGIN, top + rowH - 0.6, 0.6, C.line);

      const ticketSize = fitTextSize(ticket, fonts.bold, 8.6, ticketW - 18, 6);
      drawText(page, ticket, {
        x: MARGIN + 9,
        baseline: top + 14,
        size: ticketSize,
        font: fonts.bold,
        color: C.ink,
      });
      lines.forEach((line, lineIndex) => {
        drawText(page, line, {
          x: detailsX + 9,
          baseline: top + 14 + lineIndex * 12.6,
          size: 8.7,
          font: fonts.regular,
          color: C.text,
        });
      });
      top += rowH;
    });
  }
  }

  // Refunds only appear when at least one refund exists (or in the blank showcase report).
  if (showRefunds) {
    addContinuationPage();

    top += 24;
    ensureSpace(21 + 46 + 18 + 58);
    top = sectionHeading('Events and Refunds', top);

    {
      const gap = 8;
      const visibleRefundTypes = showcase
        ? REFUND_TYPES
        : REFUND_TYPES.filter((type) =>
            type === 'store'
              ? storeRefunds.length > 0
              : platformRefunds.some((item) => item.refund.type === type),
          );
      const summaryCardW =
        (CONTENT_W - gap * (visibleRefundTypes.length - 1)) / visibleRefundTypes.length;
      const summaryCardH = 46;
      visibleRefundTypes.forEach((type, index) => {
        const x = MARGIN + index * (summaryCardW + gap);
      const totals = summary.refunds.byType[type];
      topRoundRect(page, x, top, summaryCardW, summaryCardH, 10, C.white, C.line, 0.8);
      const cardLabel = type === 'store' ? 'Till' : REFUND_TYPE_LABELS[type];
      const cardLabelOpts = {
        x: x + 11,
        baseline: top + 14,
        size: fitTextSize(cardLabel, fonts.bold, 7.4, summaryCardW - 22, 5.8),
        font: fonts.bold,
      };
      drawText(page, cardLabel, {
        ...cardLabelOpts,
        color: type === 'store' ? C.muted : platformBrandColor(type),
      });
      const value = hasData ? formatPdfMoney(totals.total, currency) : '—';
      drawText(page, value, {
        x: x + 11,
        baseline: top + 29.5,
        size: fitTextSize(value, fonts.bold, 12.5, summaryCardW - 22, 8),
        font: fonts.bold,
        color: hasData && totals.total > 0 ? C.ink : C.faint,
      });
      const countWord = type === 'store' ? 'event' : 'refund';
      const countLabel = hasData
        ? `${totals.count} ${countWord}${totals.count === 1 ? '' : 's'}`
        : '—';
      drawText(page, countLabel, {
        x: x + 11,
        baseline: top + 40,
        size: 7.2,
        font: fonts.regular,
        color: C.faint,
      });
    });
    top += summaryCardH + 14;

    if (storeRefunds.length > 0) {
      const cols = [
        { label: 'Day', width: 78, align: 'left' as const },
        { label: 'Order no.', width: 136, align: 'left' as const },
        { label: 'Type', width: 192, align: 'left' as const },
        { label: 'Amount', width: 109.28, align: 'right' as const },
      ];
      const edges: Array<{ x: number; width: number; align: 'left' | 'right' }> = [];
      let cx = MARGIN;
      for (const col of cols) {
        edges.push({ x: cx, width: col.width, align: col.align });
        cx += col.width;
      }
      const headerH = 22;
      const rowH = 20;

      const drawTillHeader = (): void => {
        topRoundRect(page, MARGIN, top, CONTENT_W, headerH, 7, C.lineSoft, C.line, 0.75);
        cols.forEach((col, index) => {
          const edge = edges[index];
          drawText(page, col.label, {
            x: col.align === 'left' ? edge.x + 9 : edge.x + edge.width - 8,
            baseline: top + 13.8,
            size: 7.1,
            font: fonts.bold,
            color: C.muted,
            align: col.align,
          });
        });
        top += headerH;
      };

      top += 12;
      ensureSpace(18 + headerH + rowH + 4);
      drawText(page, 'Till events', {
        x: MARGIN,
        baseline: top + 9,
        size: 9.4,
        font: fonts.bold,
        color: C.inkSoft,
      });
      top += 17;
      drawTillHeader();

      storeRefunds.forEach(({ date, refund }, index) => {
        if (top + rowH > CONTENT_BOTTOM) {
          addContinuationPage();
          drawText(page, 'Till events (continued)', {
            x: MARGIN,
            baseline: top + 9,
            size: 9.4,
            font: fonts.bold,
            color: C.inkSoft,
          });
          top += 17;
          drawTillHeader();
        }
        if (index % 2 === 1) topRect(page, MARGIN, top, CONTENT_W, rowH, C.panel);
        hLine(page, MARGIN, PAGE_W - MARGIN, top + rowH - 0.6, 0.6, C.line);
        const baseline = top + rowH / 2 + 8.2 * 0.35;
        drawText(page, formatPdfDay(date), {
          x: edges[0].x + 9,
          baseline,
          size: fitTextSize(formatPdfDay(date), fonts.bold, 8.2, edges[0].width - 16, 6),
          font: fonts.bold,
          color: C.ink,
        });
        const orderText = refund.orderNumber.trim() || '—';
        const orderMax = edges[1].width - 18;
        const orderSize = fitTextSize(orderText, fonts.regular, 8.2, orderMax, 6);
        const orderDisplay = truncateToWidth(orderText, fonts.regular, orderSize, orderMax);
        const orderX = edges[1].x + 9;
        const orderWidth = drawText(page, orderDisplay, {
          x: orderX,
          baseline,
          size: orderSize,
          font: fonts.regular,
          color: orderText === '—' ? C.faint : C.brandText,
        });
        if (orderText !== '—') {
          hLine(page, orderX, orderX + orderWidth, baseline + 1.7, 0.45, C.brandText);
          recordOrderLink(page, orderX, baseline, orderWidth, orderSize, refund.id);
        }
        const optionsText = tillEventOptionText(refund.options);
        const optionsMax = edges[2].width - 18;
        drawText(page, truncateToWidth(optionsText, fonts.bold, 8.2, optionsMax), {
          x: edges[2].x + 9,
          baseline,
          size: fitTextSize(optionsText, fonts.bold, 8.2, optionsMax, 6),
          font: fonts.bold,
          color: C.inkSoft,
        });
        drawText(page, formatPdfMoney(refund.amount, currency), {
          x: edges[3].x + edges[3].width - 8,
          baseline,
          size: 8.2,
          font: fonts.bold,
          color: C.ink,
          align: 'right',
        });
        top += rowH;
      });

      top += 10;
      ensureSpace(18 + 36);
      drawText(page, 'Till events notes', {
        x: MARGIN,
        baseline: top + 9,
        size: 9.4,
        font: fonts.bold,
        color: C.inkSoft,
      });
      top += 17;
      for (const { date, refund } of storeRefunds) {
        const explanation = refund.explanation.trim() || 'No explanation recorded.';
        const lines = wrapText(explanation, fonts.regular, 8.8, CONTENT_W - 14);
        if (top + 16 + Math.min(lines.length, 3) * 12.4 + 8 > CONTENT_BOTTOM) addContinuationPage();
        const noteBaseline = top + 9;
        const datePart = `${formatPdfDay(date)} · `;
        drawText(page, datePart, {
          x: MARGIN,
          baseline: noteBaseline,
          size: 8.4,
          font: fonts.bold,
          color: C.brandText,
        });
        let noteX = MARGIN + textWidth(datePart, fonts.bold, 8.4);
        const orderNumber = refund.orderNumber.trim();
        const orderPrefix = ' · Order ';
        const orderExtra = orderNumber
          ? textWidth(`${orderPrefix}${orderNumber}`, fonts.bold, 8.4)
          : 0;
        const availableForDetails = Math.max(
          40,
          PAGE_W - MARGIN - noteX - (orderExtra > 0 ? orderExtra + 8 : 0),
        );
        const detailsText = tillEventOptionText(refund.options);
        const detailsSize = fitTextSize(detailsText, fonts.bold, 8.4, availableForDetails, 6.5);
        const detailsDisplay = truncateToWidth(
          detailsText,
          fonts.bold,
          detailsSize,
          availableForDetails,
        );
        const detailsWidth = drawText(page, detailsDisplay, {
          x: noteX,
          baseline: noteBaseline,
          size: detailsSize,
          font: fonts.bold,
          color: C.inkSoft,
        });
        noteX += detailsWidth;
        if (orderNumber !== '') {
          drawText(page, orderPrefix, {
            x: noteX,
            baseline: noteBaseline,
            size: 8.4,
            font: fonts.bold,
            color: C.brandText,
          });
          noteX += textWidth(orderPrefix, fonts.bold, 8.4);
          drawText(page, orderNumber, {
            x: noteX,
            baseline: noteBaseline,
            size: 8.4,
            font: fonts.bold,
            color: C.brandText,
          });
          const orderWidth = textWidth(orderNumber, fonts.bold, 8.4);
          hLine(page, noteX, noteX + orderWidth, noteBaseline + 1.7, 0.45, C.brandText);
          recordOrderLink(page, noteX, noteBaseline, orderWidth, 8.4, refund.id);
        }
        top += 14;
        for (const line of lines) {
          if (top + 12.4 > CONTENT_BOTTOM) addContinuationPage();
          drawText(page, line, {
            x: MARGIN + 12,
            baseline: top + 8.8,
            size: 8.8,
            font: fonts.regular,
            color: C.text,
          });
          top += 12.4;
        }
        hLine(page, MARGIN, PAGE_W - MARGIN, top + 2.5, 0.5, C.lineSoft);
        top += 10;
      }
    }

    if (platformRefunds.length > 0) {
      const cols = [
        { label: 'Day', width: 78, align: 'left' as const },
        { label: 'Platform', width: 112, align: 'left' as const },
        { label: 'Order no.', width: 136, align: 'left' as const },
        { label: 'Status', width: 80, align: 'left' as const },
        { label: 'Amount', width: 109.28, align: 'right' as const },
      ];
      const edges: Array<{ x: number; width: number; align: 'left' | 'right' }> = [];
      let cx = MARGIN;
      for (const col of cols) {
        edges.push({ x: cx, width: col.width, align: col.align });
        cx += col.width;
      }
      const headerH = 22;
      const rowH = 20;

      const drawPlatformHeader = (): void => {
        topRoundRect(page, MARGIN, top, CONTENT_W, headerH, 7, C.lineSoft, C.line, 0.75);
        cols.forEach((col, index) => {
          const edge = edges[index];
          drawText(page, col.label, {
            x: col.align === 'left' ? edge.x + 9 : edge.x + edge.width - 8,
            baseline: top + 13.8,
            size: 7.1,
            font: fonts.bold,
            color: C.muted,
            align: col.align,
          });
        });
        top += headerH;
      };

      top += 6;
      ensureSpace(18 + headerH + rowH + 4);
      drawText(page, 'Platform refunds', {
        x: MARGIN,
        baseline: top + 9,
        size: 9.4,
        font: fonts.bold,
        color: C.inkSoft,
      });
      top += 17;
      drawPlatformHeader();

      platformRefunds.forEach(({ date, refund }, index) => {
        if (top + rowH > CONTENT_BOTTOM) {
          addContinuationPage();
          drawText(page, 'Platform refunds (continued)', {
            x: MARGIN,
            baseline: top + 9,
            size: 9.4,
            font: fonts.bold,
            color: C.inkSoft,
          });
          top += 17;
          drawPlatformHeader();
        }
        if (index % 2 === 1) topRect(page, MARGIN, top, CONTENT_W, rowH, C.panel);
        hLine(page, MARGIN, PAGE_W - MARGIN, top + rowH - 0.6, 0.6, C.line);
        const baseline = top + rowH / 2 + 8.2 * 0.35;
        const statusLabel = REFUND_STATUS_LABELS[refund.status];
        drawText(page, formatPdfDay(date), {
          x: edges[0].x + 9,
          baseline,
          size: fitTextSize(formatPdfDay(date), fonts.bold, 8.2, edges[0].width - 16, 6),
          font: fonts.bold,
          color: C.ink,
        });
        const platformName = REFUND_TYPE_LABELS[refund.type].replace(' refund', '');
        drawText(page, platformName, {
          x: edges[1].x + 9,
          baseline,
          size: fitTextSize(platformName, fonts.bold, 8.2, edges[1].width - 16, 6),
          font: fonts.bold,
          color: platformBrandColor(refund.type),
        });
        const orderText = refund.orderNumber.trim() || '—';
        const orderMax = edges[2].width - 18;
        const orderSize = fitTextSize(orderText, fonts.regular, 8.2, orderMax, 6);
        const orderDisplay = truncateToWidth(orderText, fonts.regular, orderSize, orderMax);
        const orderX = edges[2].x + 9;
        const orderWidth = drawText(page, orderDisplay, {
          x: orderX,
          baseline,
          size: orderSize,
          font: fonts.regular,
          color: orderText === '—' ? C.faint : C.brandText,
        });
        if (orderText !== '—') {
          hLine(page, orderX, orderX + orderWidth, baseline + 1.7, 0.45, C.brandText);
          recordOrderLink(page, orderX, baseline, orderWidth, orderSize, refund.id);
        }
        drawText(page, statusLabel, {
          x: edges[3].x + 9,
          baseline,
          size: 8.2,
          font: fonts.bold,
          color: refundStatusColor(refund.status),
        });
        drawText(page, formatPdfMoney(refund.amount, currency), {
          x: edges[4].x + edges[4].width - 8,
          baseline,
          size: 8.2,
          font: fonts.bold,
          color: C.ink,
          align: 'right',
        });
        top += rowH;
      });
    }

    if (platformRefunds.some((item) => item.refund.explanation.trim() !== '')) {
      top += 10;
      ensureSpace(18 + 36);
      drawText(page, 'Platform refund notes', {
        x: MARGIN,
        baseline: top + 9,
        size: 9.4,
        font: fonts.bold,
        color: C.inkSoft,
      });
      top += 17;
      for (const { date, refund } of platformRefunds) {
        const note = refund.explanation.trim();
        if (!note) continue;
        const platformName = REFUND_TYPE_LABELS[refund.type].replace(' refund', '');
        const orderLabel = refund.orderNumber.trim() || '—';
        const lines = wrapText(note, fonts.regular, 8.8, CONTENT_W - 14);
        if (top + 16 + Math.min(lines.length, 3) * 12.4 + 8 > CONTENT_BOTTOM) addContinuationPage();
        const noteBaseline = top + 9;
        let noteLinkX = MARGIN;
        const datePart = `${formatPdfDay(date)}  ·  `;
        drawText(page, datePart, {
          x: noteLinkX,
          baseline: noteBaseline,
          size: 8.4,
          font: fonts.bold,
          color: C.brandText,
        });
        noteLinkX += textWidth(datePart, fonts.bold, 8.4);
        drawText(page, platformName, {
          x: noteLinkX,
          baseline: noteBaseline,
          size: 8.4,
          font: fonts.bold,
          color: platformBrandColor(refund.type),
        });
        noteLinkX += textWidth(platformName, fonts.bold, 8.4);
        const orderPrefix = '  ·  Order ';
        drawText(page, orderPrefix, {
          x: noteLinkX,
          baseline: noteBaseline,
          size: 8.4,
          font: fonts.bold,
          color: C.brandText,
        });
        noteLinkX += textWidth(orderPrefix, fonts.bold, 8.4);
        drawText(page, orderLabel, {
          x: noteLinkX,
          baseline: noteBaseline,
          size: 8.4,
          font: fonts.bold,
          color: C.brandText,
        });
        if (orderLabel !== '—') {
          const noteLinkW = textWidth(orderLabel, fonts.bold, 8.4);
          hLine(page, noteLinkX, noteLinkX + noteLinkW, noteBaseline + 1.7, 0.45, C.brandText);
          recordOrderLink(page, noteLinkX, noteBaseline, noteLinkW, 8.4, refund.id);
        }
        top += 14;
        for (const line of lines) {
          if (top + 12.4 > CONTENT_BOTTOM) addContinuationPage();
          drawText(page, line, {
            x: MARGIN + 12,
            baseline: top + 8.8,
            size: 8.8,
            font: fonts.regular,
            color: C.text,
          });
          top += 12.4;
        }
        hLine(page, MARGIN, PAGE_W - MARGIN, top + 2.5, 0.5, C.lineSoft);
        top += 10;
      }
    }
    }
  }

  const g4sCollection = summary.g4sCollection;
  const hasRefundAppendix = storeRefunds.length > 0 || platformRefunds.length > 0;
  if (hasRefundAppendix || g4sCollection !== null) {
    const captionWidth = CONTENT_W - 12;

    const drawReceiptGrid = (
      images: Array<PDFImage | null>,
      unavailableText: string,
    ): void => {
      const imageAreaTop = top;
      const imageAreaW = CONTENT_W - 12;
      const imageAreaH = Math.max(60, CONTENT_BOTTOM - imageAreaTop - 4);
      const imageGap = 12;
      const left = MARGIN + 6;
      const count = images.length;
      if (count === 0) return;

      const dimensions = (image: PDFImage | null): { width: number; height: number } =>
        image ? { width: image.width, height: image.height } : { width: 600, height: 880 };

      // Pick the grid layout that makes the images as large as possible on this page.
      let bestCols = 1;
      let bestCellW = imageAreaW;
      let bestCellH = imageAreaH;
      let bestArea = -1;
      for (let cols = 1; cols <= count; cols += 1) {
        const rows = Math.ceil(count / cols);
        const cellW = (imageAreaW - imageGap * (cols - 1)) / cols;
        const cellH = (imageAreaH - imageGap * (rows - 1)) / rows;
        if (cellW <= 0 || cellH <= 0) continue;
        let area = 0;
        for (const image of images) {
          const dims = dimensions(image);
          const scale = Math.min(cellW / dims.width, cellH / dims.height);
          area += dims.width * scale * dims.height * scale;
        }
        if (
          area > bestArea + 0.01 ||
          (Math.abs(area - bestArea) <= 0.01 && cols > bestCols)
        ) {
          bestArea = area;
          bestCols = cols;
          bestCellW = cellW;
          bestCellH = cellH;
        }
      }

      const rows = Math.ceil(count / bestCols);
      for (let rowIndex = 0; rowIndex < rows; rowIndex += 1) {
        const rowImages = images.slice(rowIndex * bestCols, rowIndex * bestCols + bestCols);
        const rowWidth =
          rowImages.length * bestCellW + Math.max(0, rowImages.length - 1) * imageGap;
        const rowStartX = left + Math.max(0, (imageAreaW - rowWidth) / 2);
        const rowTop = imageAreaTop + rowIndex * (bestCellH + imageGap);

        rowImages.forEach((image, colIndex) => {
          const dims = dimensions(image);
          const scale = Math.min(bestCellW / dims.width, bestCellH / dims.height);
          const drawW = dims.width * scale;
          const drawH = dims.height * scale;
          const x = rowStartX + colIndex * (bestCellW + imageGap) + (bestCellW - drawW) / 2;
          const y = rowTop + (bestCellH - drawH) / 2;

          if (image) {
            page.drawImage(image, {
              x,
              y: PAGE_H - y - drawH,
              width: drawW,
              height: drawH,
            });
            page.drawRectangle({
              x,
              y: PAGE_H - y - drawH,
              width: drawW,
              height: drawH,
              borderColor: C.line,
              borderWidth: 0.75,
            });
          } else {
            topRoundRect(page, x, y, drawW, drawH, 10, C.panel, C.line, 0.8);
            drawText(page, unavailableText, {
              x: x + drawW / 2,
              baseline: y + drawH / 2 + 3,
              size: Math.min(9, Math.max(6.5, drawW / 26)),
              font: fonts.regular,
              color: C.muted,
              align: 'center',
            });
          }
        });
      }
      top = imageAreaTop + imageAreaH;
    };

    const drawNoAttachmentPlaceholder = (message: string): void => {
      const areaTop = top;
      const areaW = CONTENT_W - 12;
      const areaH = Math.max(80, CONTENT_BOTTOM - areaTop - 4);
      const boxW = Math.min(areaW, 380);
      const boxH = 76;
      const x = MARGIN + 6 + (areaW - boxW) / 2;
      const y = areaTop + Math.max(0, (areaH - boxH) / 2);
      topRoundRect(page, x, y, boxW, boxH, 12, C.panel, C.line, 0.8);
      drawText(page, message, {
        x: x + boxW / 2,
        baseline: y + boxH / 2 + 3,
        size: 9,
        font: fonts.regular,
        color: C.muted,
        align: 'center',
      });
      top = areaTop + areaH;
    };

    if (hasRefundAppendix) {
      // The attachment appendix always starts on its own page, after the refunds.
      addContinuationPage();
      top += 22;
      ensureSpace(21 + 120);
      top = sectionHeading('Appendix: Events receipts and attachments', top);

      /* Till refund receipts: one page per refund, images laid out together */
      storeRefunds.forEach(({ date, refund }, refundIndex) => {
        if (refundIndex > 0) addContinuationPage();

        const explanation = refund.explanation.trim();
        const explanationLines = explanation
          ? wrapText(explanation, fonts.regular, 8.8, captionWidth)
          : [];
        const receiptIds = refund.receiptIds;
        const receiptImages = receiptIds.map((id) => embeddedReceipts.get(id) ?? null);
        const captionOptions = tillEventOptionText(refund.options);
        const orderLabel = refund.orderNumber.trim() || '—';
        const caption = `${formatPdfDay(date)}  ·  ${captionOptions}  ·  Order ${orderLabel}  ·  ${formatPdfMoney(refund.amount, currency)}${
          receiptIds.length > 1 ? `  ·  ${receiptIds.length} receipt photos` : ''
        }`;
        const captionSize = fitTextSize(caption, fonts.bold, 9.5, captionWidth, 6.5);

        appendixTargets.set(refund.id, { page, top });
        drawText(page, caption, {
          x: MARGIN,
          baseline: top + 9.5,
          size: captionSize,
          font: fonts.bold,
          color: C.brandText,
        });
        top += 17;
        for (const line of explanationLines) {
          drawText(page, line, {
            x: MARGIN + 6,
            baseline: top + 8.8,
            size: 8.8,
            font: fonts.regular,
            color: C.muted,
          });
          top += 12.4;
        }
        top += 10;
        drawReceiptGrid(
          receiptImages,
          isAttachmentExpired(date, today)
            ? EXPIRED_ATTACHMENT_MESSAGE
            : 'Receipt image unavailable',
        );
      });

      /* Platform refund appendices: same one-page-per-refund layout as till refunds */
      platformRefunds.forEach(({ date, refund }, refundIndex) => {
        if (refundIndex > 0 || storeRefunds.length > 0) addContinuationPage();

        const platformName = REFUND_TYPE_LABELS[refund.type].replace(' refund', '');
        const orderLabel = refund.orderNumber.trim() || '—';
        const total = refund.attachmentIds.length;
        const captionParts = [
          { text: `${formatPdfDay(date)}  ·  `, color: C.brandText },
          { text: platformName, color: platformBrandColor(refund.type) },
          { text: `  ·  Order ${orderLabel}  ·  `, color: C.brandText },
          {
            text: REFUND_STATUS_LABELS[refund.status],
            color: refundStatusColor(refund.status),
          },
          {
            text:
              `  ·  ${formatPdfMoney(refund.amount, currency)}` +
              (total > 1 ? `  ·  ${total} images` : ''),
            color: C.brandText,
          },
        ];
        const caption = captionParts.map((part) => part.text).join('');
        const captionSize = fitTextSize(caption, fonts.bold, 9.5, captionWidth, 6.5);

        appendixTargets.set(refund.id, { page, top });
        let captionX = MARGIN;
        for (const part of captionParts) {
          drawText(page, part.text, {
            x: captionX,
            baseline: top + 9.5,
            size: captionSize,
            font: fonts.bold,
            color: part.color,
          });
          captionX += textWidth(part.text, fonts.bold, captionSize);
        }
        top += 18;

        if (total === 0) {
          drawNoAttachmentPlaceholder('No attachment provided for this platform refund.');
          return;
        }
        const images = refund.attachmentIds.map((id) => embeddedReceipts.get(id) ?? null);
        drawReceiptGrid(
          images,
          isAttachmentExpired(date, today)
            ? EXPIRED_ATTACHMENT_MESSAGE
            : 'Attached image unavailable for this platform refund.',
        );
      });
    }

    if (g4sCollection !== null) {
      addContinuationPage();
      top += 22;
      ensureSpace(21 + 120);
      top = sectionHeading('Appendix: G4S weekly collection', top);
      g4sAppendixTarget = { page, top };
      const g4sImage =
        g4sCollection.receiptId !== null
          ? embeddedReceipts.get(g4sCollection.receiptId) ?? null
          : null;
      const g4sDate = g4sCollection.date || summary.weekStart;
      drawReceiptGrid(
        [g4sImage],
        isAttachmentExpired(g4sDate, today)
          ? EXPIRED_ATTACHMENT_MESSAGE
          : 'G4S receipt image unavailable',
      );
    }
  }

  for (const { target, refundId } of pendingAppendixLinks) {
    const destination = appendixTargets.get(refundId);
    if (destination) addGoToLink(doc, target, destination.page, destination.top);
  }

  if (g4sReceiptLink && g4sAppendixTarget) {
    const { page: sourcePage, ...rect } = g4sReceiptLink;
    addGoToRectLink(doc, sourcePage, rect, g4sAppendixTarget.page, g4sAppendixTarget.top);
  }

  if (showPeople) addContinuationPage();

  if (showIncidences) {
    top += 22;
    const firstIncidenceLines =
      incidences.length > 0
        ? wrapText(incidences[0].details.trim(), fonts.regular, 9.4, CONTENT_W - 12)
        : [];
    ensureSpace(
      21 +
        (incidences.length === 0
          ? 34
          : 17 + Math.min(firstIncidenceLines.length, 4) * 13.4 + 8),
    );
    top = sectionHeading('Incidences', top);

    if (incidences.length === 0) {
      drawText(page, 'No incidences recorded.', {
        x: MARGIN,
        baseline: top + 9.8,
        size: 9.4,
        font: fonts.regular,
        color: C.faint,
      });
      top += 16;
    } else {
      for (const item of incidences) {
        const lines = wrapText(item.details.trim(), fonts.regular, 9.4, CONTENT_W - 12);
        if (top + 17 + Math.min(lines.length, 4) * 13.4 + 8 > CONTENT_BOTTOM) addContinuationPage();

        drawText(page, formatPdfDay(item.date), {
          x: MARGIN,
          baseline: top + 9.5,
          size: 8.6,
          font: fonts.bold,
          color: C.brandText,
        });
        top += 16;
        for (const line of lines) {
          if (top + 13.4 > CONTENT_BOTTOM) addContinuationPage();
          drawText(page, line, {
            x: MARGIN + 12,
            baseline: top + 9.8,
            size: 9.4,
            font: fonts.regular,
            color: C.text,
          });
          top += 13.4;
        }
        hLine(page, MARGIN, PAGE_W - MARGIN, top + 2.5, 0.5, C.lineSoft);
        top += 10;
      }
    }
  }

  if (showStaff) {
    top += 22;
    if (staffEntries.length === 0) {
      ensureSpace(21 + 34);
      top = sectionHeading('Staff Updates', top);
      drawText(page, 'No staff updates recorded.', {
        x: MARGIN,
        baseline: top + 9.8,
        size: 9.4,
        font: fonts.regular,
        color: C.faint,
      });
      top += 16;
    } else {
      const firstStaff = staffEntries[0];
      const firstStaffLines = firstStaff.details.trim()
        ? wrapText(firstStaff.details.trim(), fonts.regular, 9.4, CONTENT_W - 12)
        : [];
      const firstStaffHeight =
        (firstStaff.name.trim() ? 17 : 0) + Math.max(1, firstStaffLines.length) * 13.4 + 12;
      ensureSpace(21 + Math.min(firstStaffHeight, 70));
      top = sectionHeading('Staff Updates', top);

      for (const item of staffEntries) {
        const name = item.name.trim();
        const details = item.details.trim();
        const lines = details ? wrapText(details, fonts.regular, 9.4, CONTENT_W - 12) : [];
        const blockHeight = (name ? 17 : 0) + Math.max(1, lines.length) * 13.4 + 12;
        if (top + Math.min(blockHeight, 70) > CONTENT_BOTTOM) addContinuationPage();

        if (name) {
          drawText(page, name, {
            x: MARGIN,
            baseline: top + 9.5,
            size: 9.4,
            font: fonts.bold,
            color: C.brandText,
          });
          top += 16;
        }
        for (const line of lines) {
          if (top + 13.4 > CONTENT_BOTTOM) addContinuationPage();
          drawText(page, line, {
            x: MARGIN + 12,
            baseline: top + 9.8,
            size: 9.4,
            font: fonts.regular,
            color: C.text,
          });
          top += 13.4;
        }
        hLine(page, MARGIN, PAGE_W - MARGIN, top + 2.5, 0.5, C.lineSoft);
        top += 10;
      }
    }
  }

  // Incidences, Staff, Requests and Notes share one continuous page flow.
  if (showRequests) {
    top += 22;
    if (requestEntries.length === 0) {
      ensureSpace(21 + 34);
      top = sectionHeading('Requests', top);
      drawText(page, 'No requests recorded.', {
        x: MARGIN,
        baseline: top + 9.8,
        size: 9.4,
        font: fonts.regular,
        color: C.faint,
      });
      top += 16;
    } else {
      ensureSpace(21 + 14.2);
      top = sectionHeading('Requests', top);

      requestEntries.forEach((item, index) => {
        if (top + 13.4 > CONTENT_BOTTOM) addContinuationPage();
        page.drawEllipse({
          x: MARGIN + 2.5,
          y: PAGE_H - (top + 7.2),
          xScale: 1.7,
          yScale: 1.7,
          color: C.brand,
        });
        flowLines(
          wrapText(item.details.trim(), fonts.regular, 9.5, CONTENT_W - 12),
          MARGIN + 12,
          fonts.regular,
          9.5,
          C.text,
          14.2,
        );
        if (index < requestEntries.length - 1) top += 5;
      });
    }
  }

  if (showNotes) {
    drawNarrativeSection('Notes', report?.commentary ?? '', 'No notes recorded.');
  }

  const pages = doc.getPages();
  const totalPages = pages.length;
  for (let index = 0; index < totalPages; index += 1) {
    const p = pages[index];
    hLine(p, MARGIN, PAGE_W - MARGIN, 798, 0.6, C.line);
    const left = `${storeName}  ·  Weekly store report  ·  ${weekLabel}`;
    drawText(p, truncateToWidth(left, fonts.regular, 7.4, CONTENT_W - 70), {
      x: MARGIN,
      baseline: 810,
      size: 7.4,
      font: fonts.regular,
      color: C.faint,
    });
    drawText(p, `Page ${index + 1} of ${totalPages}`, {
      x: PAGE_W - MARGIN,
      baseline: 810,
      size: 7.4,
      font: fonts.regular,
      color: C.faint,
      align: 'right',
    });
    if (index === totalPages - 1) {
      // Sign-off on the last page only, with the report name linked to the app website.
      const signoffSize = 8.4;
      const signoffBaseline = 831;
      const signoffPrefix = 'Made with ';
      const signoffBrand = 'VSR';
      const signoffSuffix = ' · © 2026 OneWildViktor';
      const prefixWidth = textWidth(signoffPrefix, fonts.regular, signoffSize);
      const brandWidth = textWidth(signoffBrand, fonts.bold, signoffSize);
      const suffixWidth = textWidth(signoffSuffix, fonts.regular, signoffSize);
      const groupX = PAGE_W / 2 - (prefixWidth + brandWidth + suffixWidth) / 2;
      const signoffX = groupX;
      drawText(p, signoffPrefix, {
        x: signoffX,
        baseline: signoffBaseline,
        size: signoffSize,
        font: fonts.regular,
        color: C.muted,
      });
      const brandX = signoffX + prefixWidth;
      drawText(p, signoffBrand, {
        x: brandX,
        baseline: signoffBaseline,
        size: signoffSize,
        font: fonts.bold,
        color: C.brandText,
      });
      drawText(p, signoffSuffix, {
        x: brandX + brandWidth,
        baseline: signoffBaseline,
        size: signoffSize,
        font: fonts.regular,
        color: C.muted,
      });
      addUriLink(
        doc,
        { page: p, x: brandX, baseline: signoffBaseline, width: brandWidth, size: signoffSize },
        APP_URL,
      );
    }
  }

  if (password) {
    doc.encrypt({
      userPassword: password,
      ownerPassword: randomOwnerPassword(),
      permissions: {
        printing: 'highResolution',
        copying: true,
        modifying: false,
        annotating: false,
        fillingForms: false,
        documentAssembly: false,
        contentAccessibility: true,
      },
    });
  }

  return doc.save();
}

/** A filesystem-safe, date-first filename for the weekly report PDF. */
export function weeklyReportFilename(data: AppData, weekStart: string): string {
  const slug =
    (data.settings.storeName || 'store')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'store';
  return `${weekStart}-weekly-report-${slug}.pdf`;
}
