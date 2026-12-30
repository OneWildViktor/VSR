import type { AppData, ReceiptRecord } from './types';

export type Tab = 'daily' | 'weekly' | 'preview' | 'settings';
export type ToastKind = 'success' | 'error' | 'info';

export interface UiState {
  /** The date currently loaded in the Daily view (YYYY-MM-DD) */
  dailyDate: string;
  /** Start date of the week shown in the Weekly and Preview views (YYYY-MM-DD) */
  weeklyWeekStart: string;
  /** Optional report section to open when Preview sends the user back to Weekly */
  weeklySection?: string;
}

export interface AppContext {
  readonly data: AppData;
  readonly ui: UiState;
  /** Persist the current data to the database. Returns false (and shows a toast) if storage fails. */
  save(): Promise<boolean>;
  /**
   * Atomically replace all data and receipt images in the database
   * (used by backup import and clear-all), then reset date selections.
   */
  replaceData(next: AppData, receipts: ReceiptRecord[]): Promise<boolean>;
  navigate(tab: Tab): void;
  /** Re-render the current view from scratch. */
  render(): void;
  toast(message: string, kind?: ToastKind): void;
}
