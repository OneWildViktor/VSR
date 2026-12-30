import { isDateInWeek, isValidISODate } from './dates';
import { makeId } from './ids';
import {
  APP_VERSION,
  PLATFORM_REFUND_TYPES,
  REFUND_TYPES,
  TILL_EVENT_OPTIONS,
  type AppData,
  type DailyEntry,
  type G4sCollection,
  type IncidenceItem,
  type MaintenanceItem,
  type RequestItem,
  type SicknessItem,
  type StaffItem,
  type PlatformRefund,
  type PlatformRefundStatus,
  type ReceiptRecord,
  type Refund,
  type RefundType,
  type Settings,
  type StoreRefund,
  type ThemePreference,
  type WeekStartDay,
  type WeeklyReport,
} from './types';

// Legacy localStorage keys, read once when migrating old data into IndexedDB.
export const STORAGE_KEY = 'viks-weekly-report:data:v2';
export const LEGACY_STORAGE_KEY = 'store-report:data:v1';

export const REPORT_TEXT_MAX_LENGTH = 500;

export function clampReportText(value: string): string {
  return value.slice(0, REPORT_TEXT_MAX_LENGTH);
}

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function defaultSettings(): Settings {
  return {
    storeName: '',
    managerName: '',
    currency: 'GBP',
    weekStartsOn: 1,
    theme: 'light',
    pdfPassword: '',
    postOfficeEnabled: true,
    g4sEnabled: false,
    showPreviousWeeksAlways: false,
    saveReportsToDrive: false,
  };
}

export function emptyWeeklyReport(values: Partial<WeeklyReport> = {}): WeeklyReport {
  return {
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
    weeklyTakings: null,
    totalPayrollCost: null,
    incomplete: false,
    g4sCollection: null,
    ...values,
  };
}

export function emptyData(): AppData {
  return {
    version: APP_VERSION,
    settings: defaultSettings(),
    entries: {},
    weeklyReports: {},
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNonNegative(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function normalizeSettings(raw: unknown): Settings {
  const defaults = defaultSettings();
  if (!isRecord(raw)) return defaults;
  const weekStartsOn: WeekStartDay = raw.weekStartsOn === 0 ? 0 : 1;
  const currency =
    typeof raw.currency === 'string' && /^[A-Za-z]{3}$/.test(raw.currency.trim())
      ? raw.currency.trim().toUpperCase()
      : defaults.currency;
  const theme: ThemePreference =
    raw.theme === 'system' || raw.theme === 'dark' ? raw.theme : 'light';
  return {
    storeName: asString(raw.storeName).slice(0, 120),
    managerName: asString(raw.managerName).slice(0, 120),
    currency,
    weekStartsOn,
    theme,
    pdfPassword: asString(raw.pdfPassword).slice(0, 256),
    // Post Office deposits are always available; no setting can disable them.
    postOfficeEnabled: true,
    g4sEnabled: raw.g4sEnabled === true,
    showPreviousWeeksAlways: raw.showPreviousWeeksAlways === true,
    saveReportsToDrive: raw.saveReportsToDrive === true,
  };
}

function isRefundType(value: unknown): value is RefundType {
  return typeof value === 'string' && (REFUND_TYPES as readonly string[]).includes(value);
}

function isPlatformRefundStatus(value: unknown): value is PlatformRefundStatus {
  return (
    value === 'disputed' ||
    value === 'dispute-won' ||
    value === 'dispute-lost' ||
    value === 'not-disputed' ||
    value === 'unable-to-dispute'
  );
}

function normalizePlatformRefundStatus(value: unknown): PlatformRefundStatus {
  if (isPlatformRefundStatus(value)) return value;
  // Older versions used the single status "refunded"; preserve it as "not disputed".
  if (value === 'refunded') return 'not-disputed';
  return 'disputed';
}

function normalizeRefund(raw: unknown): Refund | null {
  if (!isRecord(raw)) return null;
  if (!isRefundType(raw.type)) return null;
  const amount = asNonNegative(raw.amount);
  if (amount === null || amount <= 0) return null;
  const id = asString(raw.id).trim() || makeId('refund');

  if (raw.type === 'store') {
    // Current shape: receiptIds array. Legacy v2 data/backups used a single receiptId.
    const receiptIds: string[] = [];
    if (Array.isArray(raw.receiptIds)) {
      for (const value of raw.receiptIds) {
        if (typeof value !== 'string') continue;
        const trimmed = value.trim().slice(0, 200);
        if (trimmed && !receiptIds.includes(trimmed)) receiptIds.push(trimmed);
      }
    } else {
      const legacyReceiptId = asString(raw.receiptId).trim().slice(0, 200);
      if (legacyReceiptId) receiptIds.push(legacyReceiptId);
    }
    if (receiptIds.length === 0) return null; // every till event needs at least one receipt photo
    const rawOptions = Array.isArray(raw.options) ? raw.options : [];
    const selectedOptions = TILL_EVENT_OPTIONS.filter((option) => rawOptions.includes(option));
    const storeRefund: StoreRefund = {
      id,
      type: 'store',
      amount: roundMoney(amount),
      // Legacy till refunds default to Refund.
      options: selectedOptions.length > 0 ? selectedOptions : ['refund'],
      explanation: asString(raw.explanation).slice(0, 2000),
      // Missing in older data; those events stay link-free in the report.
      orderNumber: asString(raw.orderNumber).trim().slice(0, 120),
      receiptIds,
    };
    return storeRefund;
  }

  const platformRefund: PlatformRefund = {
    id,
    type: raw.type,
    amount: roundMoney(amount),
    // Anything unrecognised is treated as still being disputed.
    status: normalizePlatformRefundStatus(raw.status),
    orderNumber: asString(raw.orderNumber).trim().slice(0, 120),
    explanation: asString(raw.explanation).slice(0, 2000),
    attachmentIds: Array.isArray(raw.attachmentIds)
      ? [
          ...new Set(
            raw.attachmentIds
              .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
              .map((value) => value.trim().slice(0, 200)),
          ),
        ]
      : [],
  };
  return platformRefund;
}

function normalizeRefunds(raw: unknown): Refund[] {
  if (!Array.isArray(raw)) return [];
  const refunds: Refund[] = [];
  for (const item of raw) {
    const refund = normalizeRefund(item);
    if (refund) refunds.push(refund);
  }
  return refunds;
}

function normalizeEntry(raw: unknown, date: string): DailyEntry | null {
  if (!isRecord(raw)) return null;
  const grossSales = asNonNegative(raw.grossSales);
  const transactions = asNonNegative(raw.transactions);
  if (grossSales === null || transactions === null) return null;

  let notes = asString(raw.notes).slice(0, 5000);
  let refunds: Refund[];

  if (Array.isArray(raw.refunds)) {
    refunds = normalizeRefunds(raw.refunds);
  } else {
    // Version 1 migration: refunds used to be a single number and were subtracted
    // from sales. Keep the amount in the notes so nothing is silently lost.
    refunds = [];
    const legacyRefunds = asNonNegative(raw.refunds);
    if (legacyRefunds !== null && legacyRefunds > 0) {
      const note = `[Migrated from earlier version: refunds totalling ${legacyRefunds.toFixed(2)} were recorded without a category or receipt.]`;
      notes = notes ? `${notes}\n\n${note}`.slice(0, 5000) : note;
    }
  }

  return {
    date,
    grossSales: roundMoney(grossSales),
    transactions: Math.round(transactions),
    refunds,
    laborHours: asNonNegative(raw.laborHours),
    notes,
    expectedCash: asNonNegative(raw.expectedCash),
    actualCash: asNonNegative(raw.actualCash),
    postOfficeDeposit: asNonNegative(raw.postOfficeDeposit),
    updatedAt: asString(raw.updatedAt),
    needsInfo: raw.needsInfo === true,
  };
}

function normalizeMaintenanceItem(raw: unknown): MaintenanceItem | null {
  if (!isRecord(raw)) return null;
  const ticket = asString(raw.ticket).slice(0, 120);
  const details = asString(raw.details).slice(0, 2000);
  // Keep partially filled rows while someone is editing; drop blank rows.
  if (ticket.trim() === '' && details.trim() === '') return null;
  return {
    id: asString(raw.id).trim() || makeId('maint'),
    ticket,
    details,
  };
}

function normalizeIncidenceItem(raw: unknown, weekStart: string): IncidenceItem | null {
  if (!isRecord(raw)) return null;
  const date = asString(raw.date).trim();
  const details = asString(raw.details).slice(0, 2000);
  if (details.trim() === '') return null;
  if (!isValidISODate(date) || !isDateInWeek(date, weekStart)) return null;
  return {
    id: asString(raw.id).trim() || makeId('inc'),
    date,
    details,
  };
}

function normalizeStaffItem(raw: unknown): StaffItem | null {
  if (!isRecord(raw)) return null;
  const name = asString(raw.name).slice(0, 120);
  const details = asString(raw.details).slice(0, 2000);
  if (name.trim() === '' && details.trim() === '') return null;
  return {
    id: asString(raw.id).trim() || makeId('staff'),
    name,
    details,
  };
}

function normalizeRequestItem(raw: unknown): RequestItem | null {
  if (!isRecord(raw)) return null;
  const details = asString(raw.details).slice(0, 2000);
  if (details.trim() === '') return null;
  return {
    id: asString(raw.id).trim() || makeId('req'),
    details,
  };
}

function normalizeSicknessItem(raw: unknown, weekStart: string): SicknessItem | null {
  if (!isRecord(raw)) return null;
  const date = asString(raw.date).trim();
  const employeeName = asString(raw.employeeName).slice(0, 120);
  const coverDetails = asString(raw.coverDetails).slice(0, 2000);
  if (employeeName.trim() === '' && coverDetails.trim() === '') return null;
  if (!isValidISODate(date) || !isDateInWeek(date, weekStart)) return null;
  return {
    id: asString(raw.id).trim() || makeId('sick'),
    date,
    employeeName,
    coverDetails,
  };
}

function normalizeG4sCollection(raw: unknown): G4sCollection | null {
  if (typeof raw === 'number') {
    // Legacy shape: amount-only weekly collection field.
    const amount = asNonNegative(raw);
    return amount === null ? null : { date: '', amount: roundMoney(amount), receiptId: null };
  }
  if (!isRecord(raw)) return null;
  const date = asString(raw.date).trim();
  const amount = asNonNegative(raw.amount);
  const receiptId = asString(raw.receiptId).trim().slice(0, 200) || null;
  if (date === '' && amount === null && receiptId === null) return null;
  return {
    date: isValidISODate(date) ? date : '',
    amount: amount === null ? null : roundMoney(amount),
    receiptId,
  };
}

function normalizeWeeklyReport(raw: unknown, weekStart: string): WeeklyReport {
  const report = emptyWeeklyReport();
  if (!isRecord(raw)) return report;
  report.reasons = clampReportText(asString(raw.reasons));
  report.highlights = clampReportText(asString(raw.highlights));
  report.roadworks = clampReportText(asString(raw.roadworks));
  if (Array.isArray(raw.sickness)) {
    for (const item of raw.sickness) {
      const normalized = normalizeSicknessItem(item, weekStart);
      if (normalized) report.sickness.push(normalized);
    }
    report.sicknessLegacy = asString(raw.sicknessLegacy).slice(0, 5000);
  } else {
    // Earlier versions stored Sickness as one free-text field.
    report.sicknessLegacy = asString(raw.sickness).slice(0, 5000);
  }
  if (Array.isArray(raw.staff)) {
    for (const item of raw.staff) {
      const normalized = normalizeStaffItem(item);
      if (normalized) report.staff.push(normalized);
    }
  } else {
    // Earlier versions stored Staff as one free-text field.
    const legacyStaff = asString(raw.staff).slice(0, 5000);
    if (legacyStaff.trim() !== '') {
      report.staff.push({ id: makeId('staff'), name: '', details: legacyStaff });
    }
  }
  if (Array.isArray(raw.requests)) {
    for (const item of raw.requests) {
      const normalized = normalizeRequestItem(item);
      if (normalized) report.requests.push(normalized);
    }
  } else {
    // Earlier versions stored Requests as one free-text field.
    const legacyRequests = asString(raw.requests).slice(0, 5000);
    if (legacyRequests.trim() !== '') {
      report.requests.push({ id: makeId('req'), details: legacyRequests });
    }
  }
  report.commentary = clampReportText(asString(raw.commentary));
  report.weeklyTakings = asNonNegative(raw.weeklyTakings);
  report.totalPayrollCost = asNonNegative(raw.totalPayrollCost);
  report.incomplete = raw.incomplete === true;
  report.g4sCollection = normalizeG4sCollection(raw.g4sCollection);
  if (Array.isArray(raw.incidences)) {
    for (const item of raw.incidences) {
      const normalized = normalizeIncidenceItem(item, weekStart);
      if (normalized) report.incidences.push(normalized);
    }
  }
  if (Array.isArray(raw.maintenance)) {
    for (const item of raw.maintenance) {
      const normalized = normalizeMaintenanceItem(item);
      if (normalized) report.maintenance.push(normalized);
    }
  }
  return report;
}

/** Coerce unknown JSON (current or legacy) into a safe, complete AppData object. */
export function normalizeData(raw: unknown): AppData {
  const data = emptyData();
  if (!isRecord(raw)) return data;
  data.settings = normalizeSettings(raw.settings);

  if (isRecord(raw.entries)) {
    for (const [date, value] of Object.entries(raw.entries)) {
      if (!isValidISODate(date)) continue;
      const entry = normalizeEntry(value, date);
      if (entry) data.entries[date] = entry;
    }
  }

  if (isRecord(raw.weeklyReports)) {
    for (const [weekStart, value] of Object.entries(raw.weeklyReports)) {
      if (!isValidISODate(weekStart) || !isRecord(value)) continue;
      data.weeklyReports[weekStart] = normalizeWeeklyReport(value, weekStart);
    }
  } else if (isRecord(raw.weeklyNotes)) {
    // Version 1 migration: weekly notes were free-text manager commentary.
    for (const [weekStart, value] of Object.entries(raw.weeklyNotes)) {
      if (!isValidISODate(weekStart) || typeof value !== 'string' || value.trim() === '') continue;
      const report = emptyWeeklyReport();
      report.commentary = clampReportText(value);
      data.weeklyReports[weekStart] = report;
    }
  }

  return data;
}

export function normalizeReceiptRecord(raw: unknown): ReceiptRecord | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id).trim();
  const dataUrl = asString(raw.dataUrl);
  if (!id || !/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(dataUrl)) return null;
  if (dataUrl.length > 16_000_000) return null;
  return {
    id: id.slice(0, 200),
    dataUrl,
    name: asString(raw.name).slice(0, 255) || 'receipt.jpg',
    createdAt: asString(raw.createdAt),
  };
}

/** Receipt/attachment ids used by one refund. */
export function refundReceiptIds(refund: Refund): string[] {
  return refund.type === 'store' ? [...refund.receiptIds] : [...refund.attachmentIds];
}

/** Every receipt or attachment id referenced by a refund image or weekly G4S receipt. */
export function collectReceiptIds(data: AppData): Set<string> {
  const ids = new Set<string>();
  for (const entry of Object.values(data.entries)) {
    for (const refund of entry.refunds) {
      for (const id of refundReceiptIds(refund)) ids.add(id);
    }
  }
  for (const report of Object.values(data.weeklyReports)) {
    const receiptId = report.g4sCollection?.receiptId;
    if (receiptId) ids.add(receiptId);
  }
  return ids;
}

export function isWeeklyReportEmpty(report: WeeklyReport): boolean {
  if (
    report.reasons.trim() !== '' ||
    report.highlights.trim() !== '' ||
    report.roadworks.trim() !== '' ||
    report.sicknessLegacy.trim() !== '' ||
    report.commentary.trim() !== '' ||
    report.weeklyTakings !== null ||
    report.totalPayrollCost !== null ||
    report.incomplete ||
    report.g4sCollection !== null
  ) {
    return false;
  }
  if (
    report.sickness.some(
      (item) => item.employeeName.trim() !== '' || item.coverDetails.trim() !== '',
    )
  ) {
    return false;
  }
  if (report.incidences.some((item) => item.details.trim() !== '')) return false;
  if (report.staff.some((item) => item.name.trim() !== '' || item.details.trim() !== '')) return false;
  if (report.requests.some((item) => item.details.trim() !== '')) return false;
  return !report.maintenance.some((item) => item.ticket.trim() !== '' || item.details.trim() !== '');
}

export function countWeeklyReports(data: AppData): number {
  return Object.values(data.weeklyReports).filter((report) => !isWeeklyReportEmpty(report)).length;
}

export { PLATFORM_REFUND_TYPES };
