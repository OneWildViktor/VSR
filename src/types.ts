/** 0 = Sunday, 1 = Monday */
export type WeekStartDay = 0 | 1;

export const APP_NAME = "Vik's Store Report";
const configuredAppUrl = (import.meta.env.VITE_APP_URL ?? '').trim();
export const APP_URL = (
  configuredAppUrl ||
  (typeof window !== 'undefined' && window.location?.origin) ||
  'https://vsr.example.invalid'
).replace(/\/+$/, '');
export const APP_VERSION = 2 as const;

export type ThemePreference = 'system' | 'light' | 'dark';

export interface Settings {
  storeName: string;
  managerName: string;
  currency: string;
  weekStartsOn: WeekStartDay;
  /** Colour theme; system follows the device's light/dark preference. */
  theme: ThemePreference;
  pdfPassword: string;
  /** Show the Post Office deposit field on daily summaries. */
  postOfficeEnabled: boolean;
  /** Show the G4S weekly collection field on weekly reports. */
  g4sEnabled: boolean;
  /** Keep the previous-week totals action visible even with 13 weeks of data. */
  showPreviousWeeksAlways: boolean;
  /** Save generated PDF reports to the connected Google Drive account. */
  saveReportsToDrive: boolean;
}

export const PLATFORM_REFUND_TYPES = ['deliveroo', 'ubereats', 'justeat'] as const;
export type PlatformRefundType = (typeof PLATFORM_REFUND_TYPES)[number];

export const REFUND_TYPES = ['store', ...PLATFORM_REFUND_TYPES] as const;
export type RefundType = (typeof REFUND_TYPES)[number];

export const TILL_EVENT_OPTIONS = ['unpaid', 'refund', 'cancelled', 'failed'] as const;
export type TillEventOption = (typeof TILL_EVENT_OPTIONS)[number];

export const TILL_EVENT_OPTION_LABELS: Record<TillEventOption, string> = {
  unpaid: 'Unpaid',
  refund: 'Refund',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

export const PLATFORM_REFUND_STATUSES = [
  'disputed',
  'dispute-won',
  'dispute-lost',
  'not-disputed',
  'unable-to-dispute',
] as const;
export type PlatformRefundStatus = (typeof PLATFORM_REFUND_STATUSES)[number];

export const REFUND_TYPE_LABELS: Record<RefundType, string> = {
  store: 'Till events',
  deliveroo: 'Deliveroo',
  ubereats: 'Uber Eats',
  justeat: 'Just Eat',
};

export const REFUND_STATUS_LABELS: Record<PlatformRefundStatus, string> = {
  disputed: 'Disputed',
  'dispute-won': 'Dispute won',
  'dispute-lost': 'Dispute lost',
  'not-disputed': 'Not disputed',
  'unable-to-dispute': 'Unable to dispute',
};

export interface StoreRefund {
  id: string;
  type: 'store';
  amount: number;
  /** Non-exclusive options describing the till event. */
  options: TillEventOption[];
  /** Required: why the store logged the till event. */
  explanation: string;
  /** Required for new/edited till events; empty for legacy data saved before this field existed. */
  orderNumber: string;
  /** One or more receipt photos in the receipt store (IndexedDB). At least one is required. */
  receiptIds: string[];
}

export interface PlatformRefund {
  id: string;
  type: PlatformRefundType;
  amount: number;
  status: PlatformRefundStatus;
  /** Order number from Deliveroo / Uber Eats / Just Eat. Required. */
  orderNumber: string;
  /** Optional explanation / notes (receipts, screenshots, etc. can be attached below). */
  explanation: string;
  /** Optional attached images (receipts, screenshots, explanations etc.), stored with the receipts. */
  attachmentIds: string[];
}

export type Refund = StoreRefund | PlatformRefund;

export interface DailyEntry {
  /** Local calendar date, YYYY-MM-DD */
  date: string;
  /** Sales as registered by the company (gross). Refunds are never subtracted here. */
  grossSales: number;
  transactions: number;
  refunds: Refund[];
  laborHours: number | null;
  notes: string;
  /** Cash reconciliation: cash expected in the till. */
  expectedCash: number | null;
  /** Cash reconciliation: cash actually counted in the till. */
  actualCash: number | null;
  /** Post Office deposit made that day (only shown when enabled in Settings). */
  postOfficeDeposit: number | null;
  /** ISO timestamp of the last save */
  updatedAt: string;
  /** True when placeholder zeroes were saved so the day still needs real figures. */
  needsInfo: boolean;
}

export interface MaintenanceItem {
  id: string;
  /** Maintenance ticket number */
  ticket: string;
  details: string;
}

export interface IncidenceItem {
  id: string;
  /** Local calendar date (YYYY-MM-DD) within the report week */
  date: string;
  details: string;
}

export interface StaffItem {
  id: string;
  /** Optional staff member name or role */
  name: string;
  /** Performance and scheduling notes */
  details: string;
}

export interface RequestItem {
  id: string;
  /** Request made to the line manager */
  details: string;
}

export interface SicknessItem {
  id: string;
  /** Local calendar date (YYYY-MM-DD) within the report week */
  date: string;
  /** Employee who was off sick */
  employeeName: string;
  /** How the shift was covered, if it was */
  coverDetails: string;
}

export interface G4sCollection {
  /** Local calendar date (YYYY-MM-DD); empty for legacy amount-only data */
  date: string;
  amount: number | null;
  /** Courier receipt photo id in the receipt store */
  receiptId: string | null;
}

/** The narrative sections of a weekly report, saved per week start date. */
export interface WeeklyReport {
  /** Reasons for being up or down compared to the previous week */
  reasons: string;
  /** Highlights from last week */
  highlights: string;
  /** Road works or other issues affecting performance */
  roadworks: string;
  /** Structured sickness entries, each tied to a particular day of the week */
  sickness: SicknessItem[];
  /** Earlier versions stored Sickness as one free-text field; preserved and printed as-is. */
  sicknessLegacy: string;
  /** Incidences, each tied to a particular day of the week */
  incidences: IncidenceItem[];
  /** Staff performance and scheduling notes, one entry per staff member */
  staff: StaffItem[];
  /** Direct requests made to the line manager */
  requests: RequestItem[];
  /** Outstanding maintenance, each with its own ticket number */
  maintenance: MaintenanceItem[];
  /** General notes (shown as the final Notes page in the PDF) */
  commentary: string;
  /** Total weekly takings (gross) logged at the end of the week. null = use the sum of daily takings. */
  weeklyTakings: number | null;
  /** Total payroll cost for the week. */
  totalPayrollCost: number | null;
  /** True for previous/incomplete weeks that only carry a total weekly gross amount. */
  incomplete: boolean;
  /** G4S weekly courier collection (only shown when enabled in Settings). */
  g4sCollection: G4sCollection | null;
}

export interface AppData {
  version: typeof APP_VERSION;
  settings: Settings;
  entries: Record<string, DailyEntry>;
  /** Keyed by the ISO date of the week's first day */
  weeklyReports: Record<string, WeeklyReport>;
}

/**
 * A refund receipt (for till refunds) or an attached image (for platform refunds),
 * stored in IndexedDB and carried inside backup files.
 */
export interface ReceiptRecord {
  id: string;
  /** Compressed JPEG/PNG data URL */
  dataUrl: string;
  name: string;
  createdAt: string;
}
