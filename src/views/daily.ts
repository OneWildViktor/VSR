import './daily.css';
import type { AppContext } from '../app';
import { confirmAction } from '../confirm';
import {
  addDays,
  clampToCurrentWeek,
  currentWeekStart,
  isFutureWeek,
  isValidISODate,
  startOfWeek,
  todayISO,
  weekDates,
} from '../dates';
import {
  esc,
  guardDialogBackdrop,
  isDialogBackdropClick,
  numberToInput,
  parseNumberInput,
  prefersReducedMotion,
} from '../dom';
import {
  currencySymbol,
  formatDateFull,
  formatDayMedium,
  formatDayOfMonth,
  formatInteger,
  formatMoney,
  formatWeekRange,
  formatWeekdayShort,
} from '../format';
import { icons } from '../icons';
import { compressReceiptImage } from '../images';
import { makeId } from '../ids';
import {
  platformRefundCountsAsRefund,
  summarizeWeek,
  tillEventCountsAsRefund,
} from '../metrics';
import { deleteReceipts, getReceipt, getReceipts, putReceipt } from '../database';
import { isDateEditable, showEditLockMessage } from '../edit-lock';
import { refundReceiptIds, roundMoney } from '../store';
import {
  PLATFORM_REFUND_STATUSES,
  REFUND_STATUS_LABELS,
  REFUND_TYPES,
  REFUND_TYPE_LABELS,
  TILL_EVENT_OPTIONS,
  TILL_EVENT_OPTION_LABELS,
  type DailyEntry,
  type PlatformRefund,
  type PlatformRefundStatus,
  type ReceiptRecord,
  type Refund,
  type RefundType,
  type StoreRefund,
  type TillEventOption,
} from '../types';

interface AttachmentPreview {
  dataUrl: string | null;
  missing: boolean;
  name: string;
}

interface RefundDraft {
  key: string;
  /** Id of the refund as it was saved, or null for a new row. */
  sourceId: string | null;
  type: RefundType;
  options: TillEventOption[];
  amount: string;
  status: PlatformRefundStatus;
  explanation: string;
  /** Required order number for both till and platform refunds. */
  orderNumber: string;
  /** True only for pre-2.2 legacy till refunds still without an order number. */
  legacyOrderMissing: boolean;
  /** Till refunds: receipt photos. Platform refunds: optional attachments. */
  attachmentIds: string[];
  attachmentPreviews: Record<string, AttachmentPreview>;
  processing: boolean;
}

function newRefundDraft(): RefundDraft {
  return {
    key: makeId('draft'),
    sourceId: null,
    type: 'store',
    options: ['refund'],
    amount: '',
    status: 'disputed',
    explanation: '',
    orderNumber: '',
    legacyOrderMissing: false,
    attachmentIds: [],
    attachmentPreviews: {},
    processing: false,
  };
}

function draftFromRefund(refund: Refund): RefundDraft {
  return {
    key: refund.id,
    sourceId: refund.id,
    type: refund.type,
    options: refund.type === 'store' ? [...refund.options] : [],
    amount: String(refund.amount),
    status: refund.type === 'store' ? 'disputed' : refund.status,
    explanation: refund.explanation,
    orderNumber: refund.orderNumber,
    legacyOrderMissing: refund.type === 'store' && refund.orderNumber.trim() === '',
    attachmentIds: refund.type === 'store' ? [...refund.receiptIds] : [...refund.attachmentIds],
    attachmentPreviews: {},
    processing: false,
  };
}

function cloneDraft(draft: RefundDraft): RefundDraft {
  const attachmentPreviews: Record<string, AttachmentPreview> = {};
  for (const [id, preview] of Object.entries(draft.attachmentPreviews)) {
    attachmentPreviews[id] = { ...preview };
  }
  return {
    ...draft,
    options: [...draft.options],
    attachmentIds: [...draft.attachmentIds],
    attachmentPreviews,
    processing: false,
  };
}

function selectedTillOptionLabels(options: readonly TillEventOption[]): string[] {
  return TILL_EVENT_OPTIONS.filter((option) => options.includes(option)).map(
    (option) => TILL_EVENT_OPTION_LABELS[option],
  );
}

function tillOptionsSummary(options: readonly TillEventOption[]): string {
  const labels = selectedTillOptionLabels(options);
  return labels.length > 0 ? labels.join(', ') : 'Select options';
}

function cloneEntry(entry: DailyEntry): DailyEntry {
  return JSON.parse(JSON.stringify(entry)) as DailyEntry;
}

function refundAttachmentBoxHtml(draft: RefundDraft): string {
  const isStore = draft.type === 'store';
  const thumbs = draft.attachmentIds
    .map((id, thumbIndex) => {
      const preview = draft.attachmentPreviews[id];
      let inner: string;
      if (preview?.dataUrl) {
        inner = `<img class="attachment-thumb" src="${esc(preview.dataUrl)}" alt="${isStore ? 'Receipt photo' : 'Attached image'} ${thumbIndex + 1} for this ${isStore ? 'till event' : 'platform refund'}">`;
      } else if (preview?.missing) {
        inner = `<span class="attachment-missing">${icons.alert}<span>Missing</span></span>`;
      } else {
        inner = `<span class="attachment-loading">${icons.spinner}<span>Loading…</span></span>`;
      }
      return `<div class="attachment-thumb-wrap">
        ${inner}
        <button type="button" class="attachment-remove" data-refund-action="remove-attachment" data-attachment-id="${esc(id)}" aria-label="Remove ${isStore ? 'receipt photo' : 'attached image'} ${thumbIndex + 1}" title="Remove image">${icons.x}</button>
      </div>`;
    })
    .join('');

  const addLabel = isStore
    ? draft.attachmentIds.length > 0
      ? 'Add more receipt photos'
      : 'Add receipt photos'
    : draft.attachmentIds.length > 0
      ? 'Add more images'
      : 'Add images';

  return `<div class="attachment-box">
    ${thumbs ? `<div class="attachment-thumbs">${thumbs}</div>` : ''}
    <div class="attachment-actions">
      <label class="btn ghost small receipt-pick">
        ${isStore ? icons.receipt : icons.image}<span>${addLabel}</span>
        <input type="file" accept="image/*" multiple class="sr-only" data-attachment-file="refund" aria-label="${isStore ? 'Receipt photos for this till event' : 'Attach images to this platform refund'}">
      </label>
      ${
        draft.processing
          ? `<span class="attachment-progress">${icons.spinner}<span>Preparing images…</span></span>`
          : isStore
            ? `<span class="attachment-hint">Add at least one receipt photo</span>`
            : `<span class="attachment-hint">Optional — e.g. order or refund screenshots</span>`
      }
    </div>
  </div>`;
}

function refundFormFieldsHtml(draft: RefundDraft, symbol: string): string {
  const typeOptions = REFUND_TYPES.map(
    (type) => `<option value="${type}"${draft.type === type ? ' selected' : ''}>${esc(REFUND_TYPE_LABELS[type])}</option>`,
  ).join('');
  const statusOptions = PLATFORM_REFUND_STATUSES.map(
    (status) =>
      `<option value="${status}"${draft.status === status ? ' selected' : ''}>${esc(REFUND_STATUS_LABELS[status])}</option>`,
  ).join('');

  const tillOptionCheckboxes = TILL_EVENT_OPTIONS.map(
    (option) =>
      `<label class="event-option">
         <input type="checkbox" data-field="options" value="${option}"${draft.options.includes(option) ? ' checked' : ''}>
         <span>${esc(TILL_EVENT_OPTION_LABELS[option])}</span>
       </label>`,
  ).join('');

  const typeSpecific =
    draft.type === 'store'
      ? `<div class="field">
           <span class="field-label" id="refund-options-label">Options <span class="label-note">choose any that apply</span></span>
           <details class="event-options-select" id="refund-options-select">
             <summary><span id="refund-options-summary">${esc(tillOptionsSummary(draft.options))}</span></summary>
             <div class="event-options-menu" role="group" aria-labelledby="refund-options-label">
               ${tillOptionCheckboxes}
             </div>
           </details>
         </div>
         <div class="field">
           <label for="refund-order">Order number</label>
           <input class="input" id="refund-order" type="text" maxlength="120" placeholder="e.g. TT-1042" value="${esc(draft.orderNumber)}" data-field="orderNumber" autocomplete="off" spellcheck="false">
         </div>
         <div class="field">
           <label for="refund-explanation">Explanation <span class="label-note">for till events</span></label>
           <textarea class="input refund-explanation" id="refund-explanation" rows="2" maxlength="2000" placeholder="Why was this till event logged?" data-field="explanation">${esc(draft.explanation)}</textarea>
         </div>
         <div class="field">
           <span class="field-label">Receipt photos</span>
           <div id="refund-attachment-box">${refundAttachmentBoxHtml(draft)}</div>
         </div>`
      : `<div class="field-grid refund-platform-grid">
           <div class="field">
             <label for="refund-order">Order number</label>
             <input class="input" id="refund-order" type="text" maxlength="120" placeholder="e.g. 88213" value="${esc(draft.orderNumber)}" data-field="orderNumber" autocomplete="off" spellcheck="false">
           </div>
           <div class="field">
             <label for="refund-status">Status</label>
             <select class="input" id="refund-status" data-field="status">
               ${statusOptions}
             </select>
           </div>
         </div>
         <div class="field">
           <label for="refund-explanation">Explanation / notes <span class="label-note">optional</span></label>
           <textarea class="input refund-explanation" id="refund-explanation" rows="2" maxlength="2000" placeholder="What happened with this refund? Receipts or screenshots can be attached below." data-field="explanation">${esc(draft.explanation)}</textarea>
         </div>
         <div class="field">
           <span class="field-label">Receipts / screenshots / other images <span class="label-note">optional</span></span>
           <div id="refund-attachment-box">${refundAttachmentBoxHtml(draft)}</div>
         </div>`;

  return `<div class="field-grid refund-identity-grid">
      <div class="field refund-type-field">
        <label for="refund-type">Type</label>
        <select class="input" id="refund-type" data-field="type">${typeOptions}</select>
      </div>
      <div class="field refund-amount-field">
        <label for="refund-amount">Amount</label>
        <div class="money-input">
          <span aria-hidden="true">${esc(symbol)}</span>
          <input id="refund-amount" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" value="${esc(draft.amount)}" data-field="amount">
        </div>
      </div>
    </div>
    ${typeSpecific}`;
}

function draftTypeLabel(draft: RefundDraft): string {
  return REFUND_TYPE_LABELS[draft.type] ?? 'Refund';
}

function refundSummaryRowHtml(draft: RefundDraft, currency: string): string {
  const isStore = draft.type === 'store';
  const amountNumber = parseNumberInput(draft.amount);
  const amountText =
    amountNumber !== null ? formatMoney(amountNumber, currency) : draft.amount.trim() || '—';
  const metaParts: string[] = [];
  if (isStore) {
    const optionLabels = selectedTillOptionLabels(draft.options);
    if (optionLabels.length > 0) metaParts.push(optionLabels.join(', '));
  } else {
    metaParts.push(REFUND_STATUS_LABELS[draft.status] ?? draft.status);
  }
  const order = draft.orderNumber.trim();
  if (order) {
    metaParts.push(`Order ${order}`);
  } else if (isStore) {
    metaParts.push('Missing order number');
  }
  const imageCount = draft.attachmentIds.length;
  if (imageCount > 0) metaParts.push(`${imageCount} image${imageCount === 1 ? '' : 's'}`);
  const explanation = draft.explanation.trim();
  const typeLabel = draftTypeLabel(draft);

  return `<button type="button" class="daily-refund-row" data-refund-key="${esc(draft.key)}" aria-label="View ${esc(typeLabel)} of ${esc(amountText)}">
    <span class="daily-refund-main">
      <span class="daily-refund-top">
        <span class="daily-refund-type">${esc(typeLabel)}</span>
        <strong class="daily-refund-amount">${esc(amountText)}</strong>
      </span>
      <span class="daily-refund-meta">${metaParts.map((part) => `<span>${esc(part)}</span>`).join('<span aria-hidden="true">·</span>')}</span>
      ${explanation ? `<span class="daily-refund-note">${esc(explanation)}</span>` : ''}
    </span>
    <span class="daily-refund-chev" aria-hidden="true">${icons.chevronRight}</span>
  </button>`;
}

function refundViewHtml(draft: RefundDraft, currency: string): string {
  const isStore = draft.type === 'store';
  const amountNumber = parseNumberInput(draft.amount);
  const amountText =
    amountNumber !== null ? formatMoney(amountNumber, currency) : draft.amount.trim() || '—';
  const order = draft.orderNumber.trim();
  const explanation = draft.explanation.trim();
  const imageLabel = isStore ? 'Receipt photos' : 'Attachments';

  const media =
    draft.attachmentIds.length === 0
      ? `<p class="refund-view-empty">${isStore ? 'No receipt photos attached.' : 'No images attached.'}</p>`
      : `<div class="refund-view-media-grid">
          ${draft.attachmentIds
            .map((id, index) => {
              const preview = draft.attachmentPreviews[id];
              const alt = isStore
                ? `Receipt photo ${index + 1} for this till event`
                : `Attached image ${index + 1} for this platform refund`;
              if (preview?.dataUrl) {
                return `<button type="button" class="refund-view-thumb" data-thumb-id="${esc(id)}" aria-label="Open ${esc(alt)} in larger view">
                  <img src="${esc(preview.dataUrl)}" alt="${esc(alt)}">
                  <span class="refund-view-thumb-zoom" aria-hidden="true">${icons.eye}</span>
                </button>`;
              }
              if (preview?.missing) {
                return `<div class="refund-view-thumb is-missing">${icons.alert}<span>Missing</span></div>`;
              }
              return `<div class="refund-view-thumb is-loading">${icons.spinner}<span>Loading…</span></div>`;
            })
            .join('')}
        </div>`;

  const optionLabels = isStore ? selectedTillOptionLabels(draft.options) : [];

  return `<div class="refund-view">
    <dl class="refund-view-details">
      <div>
        <dt>${isStore ? 'Event type' : 'Refund type'}</dt>
        <dd>${esc(draftTypeLabel(draft))}</dd>
      </div>
      <div>
        <dt>Amount</dt>
        <dd class="refund-view-amount">${esc(amountText)}</dd>
      </div>
      ${
        isStore
          ? `<div>
               <dt>Options</dt>
               <dd>${optionLabels.length > 0 ? esc(optionLabels.join(', ')) : '<span class="refund-view-missing">No options selected.</span>'}</dd>
             </div>`
          : `<div>
               <dt>Status</dt>
               <dd>${esc(REFUND_STATUS_LABELS[draft.status] ?? draft.status)}</dd>
             </div>`
      }
      <div>
        <dt>Order number</dt>
        <dd>${order ? esc(order) : '<span class="refund-view-missing">Not recorded — edit to add the required order number.</span>'}</dd>
      </div>
      <div class="refund-view-explanation">
        <dt>${isStore ? 'Explanation' : 'Explanation / notes'}</dt>
        <dd>${explanation ? esc(explanation) : '<span class="refund-view-muted">No explanation provided.</span>'}</dd>
      </div>
    </dl>
    <section class="refund-view-attachments" aria-label="${imageLabel}">
      <h3>${imageLabel} <span class="label-note">${draft.attachmentIds.length} attached</span></h3>
      ${media}
    </section>
  </div>`;
}

function entryRowHtml(
  d: string,
  date: string,
  existing: DailyEntry | null,
  currency: string,
): string {
  const selected = d === date;
  const locked = !isDateEditable(d);
  const dayLabel = formatDayMedium(d);
  let mainContent = `<span class="entry-info">
      <span class="entry-title">${locked ? 'No entry' : 'No entry yet'}</span>
      <span class="entry-sub">${locked ? 'Locked · older than 10 days' : 'Tap to add'}</span>
    </span>`;

  if (existing) {
    const refundCount = existing.refunds.length;
    const subParts = [`${formatInteger(existing.transactions)} order${existing.transactions === 1 ? '' : 's'}`];
    if (refundCount > 0) subParts.push(`${refundCount} event${refundCount === 1 ? '' : 's'}`);
    if (existing.notes.trim()) subParts.push('has notes');
    subParts.push(locked ? 'Locked · older than 10 days' : 'Tap to edit');
    const missingBadge = existing.needsInfo
      ? `<span class="badge badge-missing daily-entry-missing">${icons.alert}<span>Missing info</span></span>`
      : '';
    mainContent = `<span class="entry-info">
        <span class="entry-title">${esc(formatMoney(existing.grossSales, currency))} <span class="entry-net">takings</span>${missingBadge}</span>
        <span class="entry-sub">${esc(subParts.join(' · '))}</span>
      </span>`;
  }

  const trailing = locked
    ? `<span class="entry-locked-icon" aria-hidden="true">${icons.lock}</span>`
    : existing
      ? `<span class="entry-actions">
           <button type="button" class="icon-btn danger small" data-delete="${d}" aria-label="Delete summary for ${esc(dayLabel)}" title="Delete summary">${icons.trash}</button>
         </span>`
      : `<span class="entry-chev" aria-hidden="true">${icons.chevronRight}</span>`;

  const actionLabel = locked
    ? `Locked daily summary for ${esc(dayLabel)}`
    : `${existing ? 'Edit' : 'Add'} daily summary for ${esc(dayLabel)}`;

  return `<li class="entry-row${selected ? ' is-selected' : ''}${existing ? '' : ' is-empty'}${locked ? ' is-locked' : ''}">
    <button type="button" class="entry-main" data-pick="${d}" aria-label="${actionLabel}${existing?.needsInfo ? ' (missing info)' : ''}${selected ? ' (selected)' : ''}">
      <span class="day-badge" aria-hidden="true">
        <span class="dow">${esc(formatWeekdayShort(d))}</span>
        <span class="dnum">${esc(formatDayOfMonth(d))}</span>
      </span>
      ${mainContent}
    </button>
    ${trailing}
  </li>`;
}

interface DailyValues {
  grossSales: number;
  transactions: number;
  laborHours: number | null;
  expectedCash: number | null;
  actualCash: number | null;
  postOfficeDeposit: number | null;
  grossBlank: boolean;
  txnsBlank: boolean;
  autoFilled: boolean;
}

type DailyValidationResult =
  | ({ ok: true } & DailyValues)
  | { ok: false; message: string; input: HTMLElement | null };

interface RefundValidationError {
  index: number;
  message: string;
  selector: string;
}

type RefundValidationResult =
  | { ok: true; refunds: Refund[] }
  | { ok: false; error: RefundValidationError };

type RefundModalState =
  | {
      mode: 'view';
      draftKey: string;
      returnFocus: HTMLElement | null;
    }
  | {
      mode: 'edit';
      draftKey: string | null;
      working: RefundDraft;
      sessionPending: Set<string>;
      returnFocus: HTMLElement | null;
    };

export function renderDaily(root: HTMLElement, ctx: AppContext): void {
  const { data, ui } = ctx;
  const settings = data.settings;
  const currency = settings.currency;
  const symbol = currencySymbol(currency);
  const postOfficeEnabled = settings.postOfficeEnabled;
  const today = todayISO();
  const storedDate = isValidISODate(ui.dailyDate) ? ui.dailyDate : today;
  const date = clampToCurrentWeek(storedDate, settings.weekStartsOn, today);
  ui.dailyDate = date;

  const weekStart = startOfWeek(date, settings.weekStartsOn);
  const isCurrentWeek =
    weekStart === currentWeekStart(settings.weekStartsOn, today);
  const weekLabel = formatWeekRange(weekStart);
  document.body.classList.remove('modal-open');

  root.innerHTML = `
    <div class="daily-shell">
      <section class="page-head">
        <p class="eyebrow">Daily summary</p>
      </section>

      <aside class="card week-card daily-week-card" aria-label="Entries for the selected week"></aside>
    </div>

    <dialog id="daily-modal" class="section-modal daily-modal" aria-labelledby="daily-modal-title">
      <form class="daily-modal-form" id="daily-form" novalidate autocomplete="off">
        <div class="section-modal-head">
          <div class="section-modal-heading">
            <p class="section-modal-eyebrow">Daily summary</p>
            <h2 id="daily-modal-title"></h2>
            <p class="muted" id="daily-modal-subtitle"></p>
          </div>
          <div class="section-modal-head-actions">
            <span id="daily-modal-status" class="daily-modal-status"></span>
            <button type="button" class="icon-btn" id="daily-modal-close" aria-label="Close daily summary" title="Close">${icons.x}</button>
          </div>
        </div>
        <div class="section-modal-body" id="daily-modal-body"></div>
        <div class="section-modal-foot daily-modal-foot">
          <button type="button" class="btn ghost" id="daily-cancel-btn">Cancel changes</button>
          <button type="submit" class="btn primary" id="daily-save-btn"></button>
        </div>
      </form>
    </dialog>

    <dialog id="refund-modal" class="refund-dialog" aria-labelledby="refund-modal-title"></dialog>

    <dialog id="daily-image-dialog" class="daily-image-dialog" aria-label="Attachment preview">
      <button type="button" class="image-overlay-close" id="daily-image-close" aria-label="Close attachment preview" title="Close">${icons.x}</button>
      <img class="image-overlay-img" id="daily-image-el" alt="">
    </dialog>
  `;

  const weekCard = root.querySelector<HTMLElement>('.daily-week-card')!;
  const dailyModal = root.querySelector<HTMLDialogElement>('#daily-modal')!;
  const dailyForm = root.querySelector<HTMLFormElement>('#daily-form')!;
  const dailyModalBody = root.querySelector<HTMLDivElement>('#daily-modal-body')!;
  const dailyModalTitle = root.querySelector<HTMLElement>('#daily-modal-title')!;
  const dailyModalSubtitle = root.querySelector<HTMLElement>('#daily-modal-subtitle')!;
  const dailyModalStatus = root.querySelector<HTMLElement>('#daily-modal-status')!;
  const dailySaveBtn = root.querySelector<HTMLButtonElement>('#daily-save-btn')!;
  const refundModal = root.querySelector<HTMLDialogElement>('#refund-modal')!;
  const imageDialog = root.querySelector<HTMLDialogElement>('#daily-image-dialog')!;
  const imageEl = root.querySelector<HTMLImageElement>('#daily-image-el')!;
  guardDialogBackdrop(dailyModal);
  guardDialogBackdrop(refundModal);
  guardDialogBackdrop(imageDialog);

  const syncBodyLock = (): void => {
    const anyOpen = [dailyModal, refundModal, imageDialog].some(
      (dialog) => dialog.open && dialog.isConnected,
    );
    document.body.classList.toggle('modal-open', anyOpen);
  };

  let drafts: RefundDraft[] = [];
  let savedBaseline: DailyEntry | null = null;
  let overlayDate: string | null = null;
  let dailyReturnFocus: HTMLElement | null = null;
  let refundState: RefundModalState | null = null;
  let imageReturnFocus: HTMLElement | null = null;
  let dailySaving = false;
  let refundSaving = false;
  /** New receipt uploads that are not saved as part of an entry yet. */
  const pendingUploaded = new Set<string>();

  let grossInput: HTMLInputElement | null = null;
  let txnInput: HTMLInputElement | null = null;
  let hoursInput: HTMLInputElement | null = null;
  let notesInput: HTMLTextAreaElement | null = null;
  let expectedCashInput: HTMLInputElement | null = null;
  let actualCashInput: HTMLInputElement | null = null;
  let poDepositInput: HTMLInputElement | null = null;
  let dailyErrorEl: HTMLParagraphElement | null = null;
  let dailyRefundsList: HTMLDivElement | null = null;
  let liveRefunds: HTMLElement | null = null;
  let liveAov: HTMLElement | null = null;
  let liveHourly: HTMLElement | null = null;
  let liveCashDiff: HTMLElement | null = null;

  const releasePending = (ids: string[], session?: Set<string>): void => {
    const pending = ids.filter((id) => pendingUploaded.has(id));
    for (const id of pending) {
      pendingUploaded.delete(id);
      session?.delete(id);
    }
    if (session) {
      for (const id of ids) session.delete(id);
    }
    if (pending.length === 0) return;
    void deleteReceipts(pending).catch((error) =>
      console.warn('Could not remove receipt image', error),
    );
  };

  const discardPendingUploads = (): void => {
    if (pendingUploaded.size === 0) return;
    releasePending([...pendingUploaded]);
  };

  const renderWeekCard = (): void => {
    const summary = summarizeWeek(data, weekStart);
    const hasWeekEntries = summary.recordedDays > 0;
    const rows = weekDates(weekStart)
      .map((d) => entryRowHtml(d, ui.dailyDate, data.entries[d] ?? null, currency))
      .join('');

    weekCard.innerHTML = `
      <div class="card-head">
        <div>
          <p class="muted">${esc(weekLabel)}</p>
        </div>
        <div class="week-nav">
          <button type="button" class="icon-btn" data-week-shift="-7" aria-label="Previous week" title="Previous week">${icons.chevronLeft}</button>
          <button type="button" class="icon-btn" data-week-shift="7" aria-label="Next week" title="Next week" ${isCurrentWeek ? 'disabled' : ''}>${icons.chevronRight}</button>
        </div>
      </div>

      <div class="mini-totals">
        <div>
          <span class="mini-label">Takings</span>
          <strong>${hasWeekEntries ? esc(formatMoney(summary.totalGross, currency)) : '—'}</strong>
        </div>
        <div>
          <span class="mini-label">Orders</span>
          <strong>${hasWeekEntries ? esc(formatInteger(summary.totalTransactions)) : '—'}</strong>
        </div>
        <div>
          <span class="mini-label">Days logged</span>
          <strong>${summary.recordedDays}<span class="of"> / 7</span></strong>
        </div>
      </div>

      <ul class="entry-list">${rows}</ul>

      <p class="week-tip">${icons.info}<span>Pick any day to open its daily summary. Saved days show takings and orders — tap on any day to add or edit.</span></p>
    `;
  };

  renderWeekCard();

  const dailyBodyHtml = (entry: DailyEntry | null): string => {
    const grossValue = entry ? numberToInput(entry.grossSales) : '';
    const txnValue = entry ? numberToInput(entry.transactions) : '';
    const hoursValue = entry ? numberToInput(entry.laborHours) : '';
    const expectedValue = entry ? numberToInput(entry.expectedCash) : '';
    const actualValue = entry ? numberToInput(entry.actualCash) : '';
    const poValue = entry ? numberToInput(entry.postOfficeDeposit) : '';

    return `<div class="daily-notice" id="daily-notice" role="status" hidden></div>
      <div class="form-stack">
        <div class="field-grid">
          <div class="field">
            <label for="d-gross">Daily takings (gross)</label>
            <div class="money-input">
              <span aria-hidden="true">${esc(symbol)}</span>
              <input id="d-gross" name="gross" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" value="${esc(grossValue)}" required>
            </div>
          </div>
          <div class="field">
            <label for="d-txns">Total orders</label>
            <input class="input" id="d-txns" name="transactions" type="number" inputmode="numeric" step="1" min="0" placeholder="0" value="${esc(txnValue)}" required>
          </div>
          <div class="field">
            <label for="d-hours">Labour hours <span class="label-note">optional</span></label>
            <input class="input" id="d-hours" name="laborHours" type="number" inputmode="decimal" step="any" min="0" placeholder="0" value="${esc(hoursValue)}">
          </div>
        </div>

        <div class="field">
          <label for="d-notes">Daily summary &amp; events <span class="label-note">optional · appear in the weekly report</span></label>
          <textarea class="input" id="d-notes" name="notes" rows="3" maxlength="5000" placeholder="How did the day go? Events, staffing, stock, wins or anything worth remembering…">${esc(entry?.notes ?? '')}</textarea>
        </div>

        <section class="refunds-section" aria-labelledby="refunds-heading">
          <div class="refunds-head">
            <div>
              <h3 id="refunds-heading">Refunds &amp; Events</h3>
            </div>
            <button type="button" class="btn ghost small" id="add-refund-btn">${icons.plus}<span>Add refund or event</span></button>
          </div>
          <div id="refunds-list" class="refunds-list"></div>
        </section>

        <section class="reconciliation-section" aria-labelledby="reconciliation-heading">
          <div class="refunds-head">
            <div>
              <h3 id="reconciliation-heading">Cash reconciliation</h3>
              <p class="hint">Expected cash in the till versus the cash you actually counted.</p>
            </div>
          </div>
          <div class="field-grid${postOfficeEnabled ? ' reconciliation-grid-3' : ''}">
            <div class="field">
              <label for="d-expected-cash">Expected cash at till</label>
              <div class="money-input">
                <span aria-hidden="true">${esc(symbol)}</span>
                <input id="d-expected-cash" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" value="${esc(expectedValue)}">
              </div>
            </div>
            <div class="field">
              <label for="d-actual-cash">Actual cash at till</label>
              <div class="money-input">
                <span aria-hidden="true">${esc(symbol)}</span>
                <input id="d-actual-cash" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" value="${esc(actualValue)}">
              </div>
            </div>
            ${
              postOfficeEnabled
                ? `<div class="field">
                     <label for="d-po-deposit">Post Office deposit <span class="label-note">optional</span></label>
                     <div class="money-input">
                       <span aria-hidden="true">${esc(symbol)}</span>
                       <input id="d-po-deposit" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" value="${esc(poValue)}">
                     </div>
                   </div>`
                : ''
            }
          </div>
          <div class="recon-line">
            <span class="recon-label">Over / short</span>
            <strong class="recon-value" data-live="cash-diff">—</strong>
            ${postOfficeEnabled ? '<span class="recon-hint">Post Office deposit made today.</span>' : ''}
          </div>
        </section>

        <div class="live-metrics" aria-label="Calculated values">
          <div class="metric">
            <span class="metric-label">Total refunds</span>
            <span class="metric-value" data-live="refunds">—</span>
          </div>
          <div class="metric">
            <span class="metric-label">AOV</span>
            <span class="metric-value" data-live="aov">—</span>
          </div>
          <div class="metric">
            <span class="metric-label">Sales / labour hr</span>
            <span class="metric-value" data-live="hourly">—</span>
          </div>
        </div>

        <p class="form-error" id="daily-form-error" role="alert" hidden></p>
      </div>`;
  };

  const updateDailySavedUi = (): void => {
    const savedExists = savedBaseline !== null;
    if (savedExists && savedBaseline!.needsInfo) {
      dailyModalStatus.innerHTML = `<span class="badge badge-missing">${icons.alert}<span>Missing info</span></span>`;
    } else if (savedExists) {
      dailyModalStatus.innerHTML = `<span class="badge badge-saved">${icons.check}<span>Saved</span></span>`;
    } else {
      dailyModalStatus.innerHTML = '';
    }
    dailySaveBtn.innerHTML = `${icons.check}<span>${savedExists ? 'Update daily summary' : 'Save daily summary'}</span>`;

    const notice = dailyModalBody.querySelector<HTMLElement>('#daily-notice');
    if (!notice) return;
    if (savedBaseline?.needsInfo) {
      notice.hidden = false;
      notice.innerHTML = `${icons.alert}<div><strong>This day is missing information — some required figures were saved as 0.</strong><span>Enter the real figures and choose Save daily summary to confirm this day.</span></div>`;
    } else {
      notice.hidden = true;
      notice.innerHTML = '';
    }
  };

  const renderRefundsList = (): void => {
    if (!dailyRefundsList) return;
    if (drafts.length === 0) {
      dailyRefundsList.innerHTML = `<div class="refunds-empty">
        <strong>No refunds or events recorded for this day.</strong>
        <span>Use “Add refund or event” for till events and Deliveroo, Uber Eats or Just Eat refunds.</span>
      </div>`;
      return;
    }
    dailyRefundsList.innerHTML = drafts
      .map((draft) => refundSummaryRowHtml(draft, currency))
      .join('');
  };

  const updateLive = (): void => {
    if (!grossInput || !txnInput || !hoursInput || !expectedCashInput || !actualCashInput) return;
    if (!liveRefunds || !liveAov || !liveHourly || !liveCashDiff) return;
    const gross = parseNumberInput(grossInput.value);
    const txns = parseNumberInput(txnInput.value);
    const hours = parseNumberInput(hoursInput.value);
    const refundsTotal = drafts.reduce((sum, draft) => {
      const counts =
        draft.type === 'store'
          ? tillEventCountsAsRefund(draft.options)
          : platformRefundCountsAsRefund(draft.status);
      return counts ? sum + (parseNumberInput(draft.amount) ?? 0) : sum;
    }, 0);

    liveRefunds.textContent = formatMoney(refundsTotal, currency);
    liveAov.textContent =
      gross !== null && txns !== null && txns > 0
        ? formatMoney(gross / txns, currency)
        : '—';
    liveHourly.textContent =
      gross !== null && hours !== null && hours > 0
        ? formatMoney(gross / hours, currency)
        : '—';

    const expected = parseNumberInput(expectedCashInput.value);
    const actual = parseNumberInput(actualCashInput.value);
    liveCashDiff.classList.remove('cash-over', 'cash-short', 'cash-balanced');
    if (expected === null && actual === null) {
      liveCashDiff.textContent = '—';
    } else if (expected === null || actual === null) {
      liveCashDiff.textContent = 'Enter both figures';
    } else {
      const diff = actual - expected;
      if (diff === 0) {
        liveCashDiff.textContent = `${formatMoney(0, currency)} balanced`;
        liveCashDiff.classList.add('cash-balanced');
      } else if (diff > 0) {
        liveCashDiff.textContent = `+${formatMoney(diff, currency)} over`;
        liveCashDiff.classList.add('cash-over');
      } else {
        liveCashDiff.textContent = `${formatMoney(diff, currency)} short`;
        liveCashDiff.classList.add('cash-short');
      }
    }
  };

  const clearDailyError = (): void => {
    if (!dailyErrorEl) return;
    if (dailyErrorEl.hidden) return;
    dailyErrorEl.hidden = true;
    dailyErrorEl.textContent = '';
    dailyForm.querySelectorAll('.has-error').forEach((el) => el.classList.remove('has-error'));
    dailyForm
      .querySelectorAll('[aria-invalid="true"]')
      .forEach((el) => el.removeAttribute('aria-invalid'));
  };

  const showDailyError = (message: string, input?: HTMLElement | null): void => {
    clearDailyError();
    if (!dailyErrorEl) return;
    dailyErrorEl.textContent = message;
    dailyErrorEl.hidden = false;
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      input.closest('.field')?.classList.add('has-error');
      input.focus();
      if (typeof input.scrollIntoView === 'function') {
        input.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      }
    }
  };

  const showDailyRefundError = (error: RefundValidationError): void => {
    clearDailyError();
    if (!dailyErrorEl) return;
    dailyErrorEl.textContent = error.message;
    dailyErrorEl.hidden = false;
    const draft = drafts[error.index];
    const row = draft && dailyRefundsList
      ? dailyRefundsList.querySelector<HTMLElement>(
          `.daily-refund-row[data-refund-key="${CSS.escape(draft.key)}"]`,
        )
      : null;
    row?.classList.add('has-error');
    const target = row ?? dailyErrorEl;
    target.focus?.();
    target.scrollIntoView({
      block: 'center',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  };

  const validateDailyFields = (autoFillBlanks: boolean): DailyValidationResult => {
    if (
      !grossInput ||
      !txnInput ||
      !hoursInput ||
      !expectedCashInput ||
      !actualCashInput
    ) {
      return { ok: false, message: 'The daily form is not ready yet.', input: null };
    }

    let gross: number | null;
    const grossBlank = grossInput.value.trim() === '';
    let autoFilled = false;
    if (grossBlank) {
      if (!autoFillBlanks) {
        return {
          ok: false,
          message: 'Enter the daily takings. Enter 0 if the store was closed.',
          input: grossInput,
        };
      }
      gross = 0;
      autoFilled = true;
    } else {
      gross = parseNumberInput(grossInput.value);
      if (gross === null) {
        return {
          ok: false,
          message: 'Enter the daily takings. Enter 0 if the store was closed.',
          input: grossInput,
        };
      }
      if (gross < 0) {
        return { ok: false, message: 'Daily takings cannot be negative.', input: grossInput };
      }
    }

    let transactions: number | null;
    const txnsBlank = txnInput.value.trim() === '';
    if (txnsBlank) {
      if (!autoFillBlanks) {
        return {
          ok: false,
          message: 'Enter the total number of orders. Enter 0 if there were none.',
          input: txnInput,
        };
      }
      transactions = 0;
      autoFilled = true;
    } else {
      transactions = parseNumberInput(txnInput.value);
      if (transactions === null) {
        return {
          ok: false,
          message: 'Enter the total number of orders. Enter 0 if there were none.',
          input: txnInput,
        };
      }
      if (!Number.isInteger(transactions) || transactions < 0) {
        return {
          ok: false,
          message: 'Total orders must be a whole number, 0 or more.',
          input: txnInput,
        };
      }
    }

    const laborHours = parseNumberInput(hoursInput.value);
    if (laborHours !== null && laborHours < 0) {
      return { ok: false, message: 'Labour hours cannot be negative.', input: hoursInput };
    }

    const expectedCash = parseNumberInput(expectedCashInput.value);
    if (expectedCash !== null && expectedCash < 0) {
      return { ok: false, message: 'Expected cash cannot be negative.', input: expectedCashInput };
    }
    const actualCash = parseNumberInput(actualCashInput.value);
    if (actualCash !== null && actualCash < 0) {
      return { ok: false, message: 'Actual cash cannot be negative.', input: actualCashInput };
    }

    let postOfficeDeposit = savedBaseline?.postOfficeDeposit ?? null;
    if (postOfficeEnabled && poDepositInput) {
      const po = parseNumberInput(poDepositInput.value);
      if (po !== null && po < 0) {
        return {
          ok: false,
          message: 'Post Office deposit cannot be negative.',
          input: poDepositInput,
        };
      }
      postOfficeDeposit = po;
    }

    return {
      ok: true,
      grossSales: gross,
      transactions,
      laborHours,
      expectedCash,
      actualCash,
      postOfficeDeposit,
      grossBlank,
      txnsBlank,
      autoFilled,
    };
  };

  const validateRefundDrafts = async (list: RefundDraft[]): Promise<RefundValidationResult> => {
    const refunds: Refund[] = [];
    for (let index = 0; index < list.length; index += 1) {
      const draft = list[index];
      const amount = parseNumberInput(draft.amount);
      if (amount === null || amount <= 0) {
        return {
          ok: false,
          error: {
            index,
            message: 'Enter an amount greater than 0 for each refund or event.',
            selector: 'input[data-field="amount"]',
          },
        };
      }

      if (draft.type === 'store') {
        if (draft.options.length === 0) {
          return {
            ok: false,
            error: {
              index,
              message: 'Choose at least one option for each till event.',
              selector: '#refund-options-select > summary',
            },
          };
        }
        if (draft.explanation.trim() === '') {
          return {
            ok: false,
            error: {
              index,
              message: 'Explain each till event — an explanation is required.',
              selector: 'textarea[data-field="explanation"]',
            },
          };
        }
        if (draft.orderNumber.trim() === '' && !draft.legacyOrderMissing) {
          return {
            ok: false,
            error: {
              index,
              message: 'Enter the order number for each till event.',
              selector: 'input[data-field="orderNumber"]',
            },
          };
        }
        if (draft.attachmentIds.length === 0) {
          return {
            ok: false,
            error: {
              index,
              message: 'Attach at least one receipt photo for each till event.',
              selector: 'input[data-attachment-file]',
            },
          };
        }
      } else if (draft.orderNumber.trim() === '') {
        return {
          ok: false,
          error: {
            index,
            message: 'Enter the order number for each Deliveroo, Uber Eats or Just Eat refund.',
            selector: 'input[data-field="orderNumber"]',
          },
        };
      }

      // Every listed image must still exist in receipt storage.
      for (const attachmentId of draft.attachmentIds) {
        let exists = false;
        try {
          exists = (await getReceipt(attachmentId)) !== undefined;
        } catch (error) {
          console.error(error);
        }
        if (!exists) {
          draft.attachmentPreviews[attachmentId] = { dataUrl: null, missing: true, name: '' };
          return {
            ok: false,
            error: {
              index,
              message:
                draft.type === 'store'
                  ? 'A receipt photo for this till event is missing. Remove it or attach it again.'
                  : 'An attached image is missing. Remove it or attach it again.',
              selector: 'input[data-attachment-file]',
            },
          };
        }
      }

      if (draft.type === 'store') {
        const storeRefund: StoreRefund = {
          id: draft.sourceId ?? makeId('refund'),
          type: 'store',
          amount: roundMoney(amount),
          options: TILL_EVENT_OPTIONS.filter((option) => draft.options.includes(option)),
          explanation: draft.explanation.trim().slice(0, 2000),
          orderNumber: draft.orderNumber.trim().slice(0, 120),
          receiptIds: [...draft.attachmentIds],
        };
        refunds.push(storeRefund);
      } else {
        const platformRefund: PlatformRefund = {
          id: draft.sourceId ?? makeId('refund'),
          type: draft.type,
          amount: roundMoney(amount),
          status: (PLATFORM_REFUND_STATUSES as readonly string[]).includes(draft.status)
            ? draft.status
            : 'disputed',
          orderNumber: draft.orderNumber.trim().slice(0, 120),
          explanation: draft.explanation.trim().slice(0, 2000),
          attachmentIds: [...draft.attachmentIds],
        };
        refunds.push(platformRefund);
      }
    }
    return { ok: true, refunds };
  };

  const buildEntry = (
    entryDate: string,
    daily: DailyValues,
    refunds: Refund[],
    needsInfo: boolean,
  ): DailyEntry => ({
    date: entryDate,
    grossSales: roundMoney(daily.grossSales),
    transactions: daily.transactions,
    refunds,
    laborHours: daily.laborHours,
    notes: (notesInput?.value ?? '').trim().slice(0, 5000),
    expectedCash: daily.expectedCash === null ? null : roundMoney(daily.expectedCash),
    actualCash: daily.actualCash === null ? null : roundMoney(daily.actualCash),
    postOfficeDeposit:
      daily.postOfficeDeposit === null ? null : roundMoney(daily.postOfficeDeposit),
    updatedAt: new Date().toISOString(),
    needsInfo,
  });

  // ---------------------------------------------------------------------------
  // Refund dialog (nested inside the daily overlay)
  // ---------------------------------------------------------------------------

  const refundDialogHtml = (inner: string, view: boolean): string =>
    view
      ? `<div class="refund-dialog-card">
           ${inner}
         </div>`
      : `<form class="refund-dialog-card" id="refund-form" novalidate autocomplete="off">
           ${inner}
         </form>`;

  const renderRefundView = (draft: RefundDraft): void => {
    const isStore = draft.type === 'store';
    refundModal.innerHTML = refundDialogHtml(
      `<div class="refund-dialog-head">
         <div class="refund-dialog-heading">
           <p class="eyebrow">${isStore ? 'Event details' : 'Refund details'}</p>
           <h2 id="refund-modal-title">${esc(draftTypeLabel(draft))}</h2>
         </div>
         <button type="button" class="icon-btn" data-refund-action="close" aria-label="Close ${isStore ? 'event' : 'refund'} details" title="Close">${icons.x}</button>
       </div>
       <div class="refund-dialog-body" id="refund-dialog-body">${refundViewHtml(draft, currency)}</div>
       <div class="refund-dialog-foot">
         <button type="button" class="btn ghost danger-text" data-refund-action="delete-view">${icons.trash}<span>Delete</span></button>
         <button type="button" class="btn ghost" data-refund-action="edit">${icons.edit}<span>Edit</span></button>
         <button type="button" class="btn primary" data-refund-action="close">Close</button>
       </div>`,
      true,
    );
  };

  const renderRefundForm = (): void => {
    if (!refundState || refundState.mode !== 'edit') return;
    const working = refundState.working;
    const isStore = working.type === 'store';
    const title =
      refundState.draftKey === null
        ? isStore
          ? 'Add till event'
          : 'Add refund'
        : isStore
          ? 'Edit till event'
          : 'Edit refund';
    refundModal.innerHTML = refundDialogHtml(
      `<div class="refund-dialog-head">
         <div class="refund-dialog-heading">
           <p class="eyebrow">${esc(draftTypeLabel(working))}</p>
           <h2 id="refund-modal-title">${esc(title)}</h2>
         </div>
         <button type="button" class="icon-btn" data-refund-action="close" aria-label="Close ${isStore ? 'till event' : 'refund'} form" title="Close">${icons.x}</button>
       </div>
       <div class="refund-dialog-body" id="refund-dialog-body">
         <div class="form-stack">
           ${refundFormFieldsHtml(working, symbol)}
           <p class="form-error" id="refund-error" role="alert" hidden></p>
         </div>
       </div>
       <div class="refund-dialog-foot">
         <button type="button" class="btn ghost" data-refund-action="cancel-edit">Cancel</button>
         <button type="submit" class="btn primary" id="refund-save-btn">${icons.check}<span>Save ${isStore ? 'till event' : 'refund'}</span></button>
       </div>`,
      false,
    );
  };

  const renderRefundAttachmentBox = (): void => {
    if (!refundState || refundState.mode !== 'edit') return;
    const box = refundModal.querySelector<HTMLElement>('#refund-attachment-box');
    if (box) box.innerHTML = refundAttachmentBoxHtml(refundState.working);
  };

  const clearRefundError = (): void => {
    const errorEl = refundModal.querySelector<HTMLParagraphElement>('#refund-error');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    refundModal.querySelectorAll('.has-error').forEach((el) => el.classList.remove('has-error'));
    refundModal
      .querySelectorAll('[aria-invalid="true"]')
      .forEach((el) => el.removeAttribute('aria-invalid'));
  };

  const showRefundError = (message: string, selector?: string): void => {
    clearRefundError();
    const errorEl = refundModal.querySelector<HTMLParagraphElement>('#refund-error');
    if (errorEl) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    }
    if (!selector) return;
    const target = refundModal.querySelector<HTMLElement>(selector);
    if (!target) return;
    target.setAttribute('aria-invalid', 'true');
    target.closest('.field')?.classList.add('has-error');
    target.focus();
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({
        block: 'center',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    }
  };

  const openRefundModal = (): void => {
    if (!refundModal.open) refundModal.showModal();
    syncBodyLock();
  };

  const closeRefundModalOnly = (): void => {
    if (refundModal.open) refundModal.close();
    syncBodyLock();
  };

  const cancelRefundDialog = (): void => {
    if (refundSaving) return;
    const state = refundState;
    if (state && state.mode === 'edit' && state.sessionPending.size > 0) {
      releasePending([...state.sessionPending], state.sessionPending);
    }
    const returnFocus = state?.returnFocus ?? null;
    refundState = null;
    closeRefundModalOnly();
    if (returnFocus && returnFocus.isConnected) returnFocus.focus();
  };

  const hydrateDraft = async (draft: RefundDraft): Promise<void> => {
    const missingIds = draft.attachmentIds.filter((id) => {
      const preview = draft.attachmentPreviews[id];
      return !preview?.dataUrl && !preview?.missing;
    });
    if (missingIds.length === 0) return;
    let records = new Map<string, ReceiptRecord>();
    try {
      records = await getReceipts(missingIds);
    } catch (error) {
      console.warn('Could not load receipt photos', error);
    }
    for (const id of missingIds) {
      const record = records.get(id);
      draft.attachmentPreviews[id] = record
        ? { dataUrl: record.dataUrl, missing: false, name: record.name }
        : { dataUrl: null, missing: true, name: '' };
    }
  };

  const openRefundView = (key: string): void => {
    const draft = drafts.find((item) => item.key === key);
    if (!draft) return;
    const returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    refundState = { mode: 'view', draftKey: key, returnFocus };
    renderRefundView(draft);
    openRefundModal();
    const closeBtn = refundModal.querySelector<HTMLButtonElement>(
      '.refund-dialog-head [data-refund-action="close"]',
    );
    closeBtn?.focus();
    void hydrateDraft(draft).then(() => {
      if (refundState?.mode === 'view' && refundState.draftKey === key) {
        if (!refundModal.open) return;
        renderRefundView(draft);
      }
    });
  };

  const openRefundNew = (): void => {
    const working = newRefundDraft();
    const returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    refundState = {
      mode: 'edit',
      draftKey: null,
      working,
      sessionPending: new Set<string>(),
      returnFocus,
    };
    renderRefundForm();
    openRefundModal();
    refundModal
      .querySelector<HTMLInputElement>('input[data-field="amount"]')
      ?.focus();
  };

  const openRefundEditFromView = (): void => {
    if (!refundState || refundState.mode !== 'view') return;
    const draft = drafts.find((item) => item.key === refundState!.draftKey);
    if (!draft) return;
    refundState = {
      mode: 'edit',
      draftKey: draft.key,
      working: cloneDraft(draft),
      sessionPending: new Set<string>(),
      returnFocus: refundState.returnFocus,
    };
    renderRefundForm();
    openRefundModal();
    refundModal
      .querySelector<HTMLSelectElement>('#refund-type')
      ?.focus();
  };

  const deleteViewedRefund = async (): Promise<void> => {
    if (!refundState || refundState.mode !== 'view') return;
    const draft = drafts.find((item) => item.key === refundState!.draftKey);
    if (!draft) return;
    const kindLabel = draft.type === 'store' ? 'till event' : 'refund';
    const ok = await confirmAction({
      title: `Remove this ${kindLabel}?`,
      message: 'This change is kept in the daily form until you save the day.',
      eyebrow: 'Daily summary',
      confirmLabel: `Remove ${kindLabel}`,
      danger: true,
      icon: icons.trash,
    });
    if (!ok) return;
    const index = drafts.findIndex((item) => item.key === draft.key);
    if (index >= 0) drafts.splice(index, 1);
    refundState = null;
    closeRefundModalOnly();
    clearDailyError();
    renderRefundsList();
    updateLive();
    dailyModal.querySelector<HTMLButtonElement>('#add-refund-btn')?.focus();
  };

  const handleRefundFiles = async (session: Extract<RefundModalState, { mode: 'edit' }>, files: File[]): Promise<void> => {
    const working = session.working;
    working.processing = true;
    let attachError: string | null = null;
    renderRefundAttachmentBox();
    try {
      for (const file of files) {
        try {
          const compressed = await compressReceiptImage(file);
          if (refundState !== session || refundState.mode !== 'edit') return;
          const record: ReceiptRecord = {
            id: makeId('rcpt'),
            dataUrl: compressed.dataUrl,
            name: (file.name || (working.type === 'store' ? 'receipt.jpg' : 'attachment.jpg')).slice(
              0,
              255,
            ),
            createdAt: new Date().toISOString(),
          };
          await putReceipt(record);
          if (refundState !== session || refundState.mode !== 'edit') {
            void deleteReceipts([record.id]).catch(() => undefined);
            return;
          }
          working.attachmentIds.push(record.id);
          working.attachmentPreviews[record.id] = {
            dataUrl: record.dataUrl,
            missing: false,
            name: record.name,
          };
          pendingUploaded.add(record.id);
          session.sessionPending.add(record.id);
        } catch (error) {
          attachError ??=
            error instanceof Error ? error.message : 'Could not attach that image. Try again.';
        }
      }
    } finally {
      working.processing = false;
      if (refundState === session && refundState.mode === 'edit') {
        if (attachError) showRefundError(attachError);
        else clearRefundError();
        renderRefundAttachmentBox();
      }
    }
  };

  const detachWorkingAttachments = (
    working: RefundDraft,
    sessionPending: Set<string>,
  ): void => {
    const pending = working.attachmentIds.filter((id) => pendingUploaded.has(id));
    releasePending(pending, sessionPending);
    working.attachmentIds = [];
    working.attachmentPreviews = {};
    working.processing = false;
  };

  const saveRefundDialog = async (): Promise<void> => {
    if (refundSaving) return;
    if (!refundState || refundState.mode !== 'edit') return;
    const state = refundState;
    const working = state.working;
    clearRefundError();
    // Saving an edited legacy refund requires the order number to be filled in.
    working.legacyOrderMissing = false;

    if (working.processing) {
      showRefundError('Wait for the receipt or attachment images to finish processing, then save again.');
      return;
    }

    const daily = validateDailyFields(true);
    if (!daily.ok) {
      showRefundError(daily.message);
      return;
    }

    const candidateDrafts =
      state.draftKey === null
        ? [...drafts, working]
        : drafts.map((draft) => (draft.key === state.draftKey ? working : draft));

    const result = await validateRefundDrafts(candidateDrafts);
    if (refundState !== state) return;
    if (!result.ok) {
      const failedDraft = candidateDrafts[result.error.index];
      if (failedDraft === working) {
        renderRefundAttachmentBox();
        showRefundError(result.error.message, result.error.selector);
      } else {
        showRefundError(
          `Item ${result.error.index + 1} on this day needs attention: ${result.error.message}`,
        );
      }
      return;
    }
    if (!overlayDate) return;

    const entryDate = overlayDate;
    const autoFilled = daily.autoFilled;
    const needsInfo = autoFilled || (savedBaseline?.needsInfo ?? false);
    const entry = buildEntry(entryDate, daily, result.refunds, needsInfo);

    const oldReceiptIds = (savedBaseline?.refunds ?? []).flatMap(refundReceiptIds);
    const newReceiptIds = new Set(result.refunds.flatMap(refundReceiptIds));
    const previousEntry = data.entries[entryDate];

    refundSaving = true;
    data.entries[entryDate] = entry;
    let saved = false;
    try {
      saved = await ctx.save();
    } finally {
      refundSaving = false;
    }
    if (refundState !== state) return;
    if (!saved) {
      if (previousEntry) data.entries[entryDate] = previousEntry;
      else delete data.entries[entryDate];
      showRefundError('Could not save the event/refund and daily summary. Try again.');
      return;
    }

    drafts = candidateDrafts;
    savedBaseline = cloneEntry(entry);

    if (daily.grossBlank && grossInput) grossInput.value = '0';
    if (daily.txnsBlank && txnInput) txnInput.value = '0';

    for (const id of state.sessionPending) pendingUploaded.delete(id);
    state.sessionPending.clear();

    const removed = oldReceiptIds.filter((id) => !newReceiptIds.has(id));
    if (removed.length > 0) {
      void deleteReceipts(removed).catch((error) => console.warn('Could not remove unused receipt', error));
    }

    const returnFocus = state.returnFocus;
    refundState = null;
    closeRefundModalOnly();

    clearDailyError();
    renderRefundsList();
    updateLive();
    updateDailySavedUi();
    renderWeekCard();
    dailyReturnFocus =
      weekCard.querySelector<HTMLButtonElement>(`.entry-main[data-pick="${entryDate}"]`) ??
      dailyReturnFocus;

    const focusTarget =
      (returnFocus && returnFocus.isConnected ? returnFocus : null) ??
      dailyModal.querySelector<HTMLButtonElement>('#add-refund-btn');
    focusTarget?.focus();
  };

  // ---------------------------------------------------------------------------
  // Daily overlay
  // ---------------------------------------------------------------------------

  const closeDailyOverlay = (): void => {
    if (imageDialog.open) imageDialog.close();
    if (refundModal.open) refundModal.close();
    refundState = null;
    if (dailyModal.open) dailyModal.close();
    syncBodyLock();
  };

  const cancelDailyOverlay = (): void => {
    if (dailySaving || refundSaving) return;
    if (refundState) cancelRefundDialog();
    discardPendingUploads();
    const returnFocus = dailyReturnFocus;
    closeDailyOverlay();
    overlayDate = null;
    savedBaseline = null;
    drafts = [];
    grossInput = null;
    txnInput = null;
    hoursInput = null;
    notesInput = null;
    expectedCashInput = null;
    actualCashInput = null;
    poDepositInput = null;
    dailyErrorEl = null;
    dailyRefundsList = null;
    liveRefunds = null;
    liveAov = null;
    liveHourly = null;
    liveCashDiff = null;
    if (returnFocus && returnFocus.isConnected) returnFocus.focus();
  };

  const assignDailyRefs = (): void => {
    grossInput = dailyModalBody.querySelector<HTMLInputElement>('#d-gross');
    txnInput = dailyModalBody.querySelector<HTMLInputElement>('#d-txns');
    hoursInput = dailyModalBody.querySelector<HTMLInputElement>('#d-hours');
    notesInput = dailyModalBody.querySelector<HTMLTextAreaElement>('#d-notes');
    expectedCashInput = dailyModalBody.querySelector<HTMLInputElement>('#d-expected-cash');
    actualCashInput = dailyModalBody.querySelector<HTMLInputElement>('#d-actual-cash');
    poDepositInput = dailyModalBody.querySelector<HTMLInputElement>('#d-po-deposit');
    dailyErrorEl = dailyModalBody.querySelector<HTMLParagraphElement>('#daily-form-error');
    dailyRefundsList = dailyModalBody.querySelector<HTMLDivElement>('#refunds-list');
    liveRefunds = dailyModalBody.querySelector<HTMLElement>('[data-live="refunds"]');
    liveAov = dailyModalBody.querySelector<HTMLElement>('[data-live="aov"]');
    liveHourly = dailyModalBody.querySelector<HTMLElement>('[data-live="hourly"]');
    liveCashDiff = dailyModalBody.querySelector<HTMLElement>('[data-live="cash-diff"]');
  };

  const openDailyOverlay = (chosen: string, opener: HTMLElement | null): void => {
    if (!isValidISODate(chosen)) return;
    if (!isDateEditable(chosen)) {
      showEditLockMessage();
      return;
    }
    const existingEntry = data.entries[chosen] ?? null;
    overlayDate = chosen;
    ui.dailyDate = chosen;
    savedBaseline = existingEntry ? cloneEntry(existingEntry) : null;
    drafts = (existingEntry?.refunds ?? []).map(draftFromRefund);
    discardPendingUploads();

    renderWeekCard();
    dailyReturnFocus =
      weekCard.querySelector<HTMLButtonElement>(`.entry-main[data-pick="${chosen}"]`) ?? opener;

    dailyModalTitle.textContent = formatDateFull(chosen);
    dailyModalSubtitle.textContent = `Week of ${weekLabel} · daily summary`;
    dailyModalBody.innerHTML = dailyBodyHtml(existingEntry);
    assignDailyRefs();
    updateDailySavedUi();
    renderRefundsList();
    updateLive();

    if (!dailyModal.open) dailyModal.showModal();
    syncBodyLock();
    requestAnimationFrame(() => {
      if (dailyModal.open) grossInput?.focus();
    });
  };

  const saveDailyFromOverlay = async (): Promise<void> => {
    if (dailySaving) return;
    if (!overlayDate) return;
    const entryDate = overlayDate;
    clearDailyError();

    const daily = validateDailyFields(false);
    if (!daily.ok) {
      showDailyError(daily.message, daily.input);
      return;
    }

    if (drafts.some((draft) => draft.processing)) {
      showDailyError('Wait for the receipt or attachment images to finish processing, then save again.');
      return;
    }

    const result = await validateRefundDrafts(drafts);
    if (overlayDate !== entryDate) return;
    if (!result.ok) {
      showDailyRefundError(result.error);
      return;
    }

    const entry = buildEntry(entryDate, daily, result.refunds, false);
    const oldReceiptIds = (savedBaseline?.refunds ?? []).flatMap(refundReceiptIds);
    const newReceiptIds = new Set(result.refunds.flatMap(refundReceiptIds));
    const previousEntry = data.entries[entryDate];

    dailySaving = true;
    data.entries[entryDate] = entry;
    let saved = false;
    try {
      saved = await ctx.save();
    } finally {
      dailySaving = false;
    }
    if (overlayDate !== entryDate) return;
    if (!saved) {
      if (previousEntry) data.entries[entryDate] = previousEntry;
      else delete data.entries[entryDate];
      showDailyError('Could not save the daily summary. Check device storage and try again.');
      return;
    }

    const removed = oldReceiptIds.filter((id) => !newReceiptIds.has(id));
    if (removed.length > 0) {
      void deleteReceipts(removed).catch((error) => console.warn('Could not remove unused receipt', error));
    }
    pendingUploaded.clear();

    savedBaseline = cloneEntry(entry);
    overlayDate = null;
    dailyReturnFocus = null;
    closeDailyOverlay();
    ui.dailyDate = entryDate;
    ctx.render();
    window.dispatchEvent(new CustomEvent('vsr-daily-saved', { detail: { date: entryDate } }));
  };

  // ---------------------------------------------------------------------------
  // Image overlay dialog
  // ---------------------------------------------------------------------------

  const openImageDialog = (src: string, alt: string): void => {
    imageReturnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    imageEl.src = src;
    imageEl.alt = alt;
    if (!imageDialog.open) imageDialog.showModal();
    syncBodyLock();
    root.querySelector<HTMLButtonElement>('#daily-image-close')?.focus();
  };

  const closeImageDialog = (): void => {
    if (imageDialog.open) imageDialog.close();
    imageEl.removeAttribute('src');
    imageEl.alt = '';
    syncBodyLock();
    if (imageReturnFocus && imageReturnFocus.isConnected) imageReturnFocus.focus();
    imageReturnFocus = null;
  };

  // ---------------------------------------------------------------------------
  // Event wiring
  // ---------------------------------------------------------------------------

  dailyModal.addEventListener('cancel', (event) => {
    if (event.target !== dailyModal) return;
    event.preventDefault();
    cancelDailyOverlay();
  });
  dailyModal.addEventListener('close', syncBodyLock);
  dailyModal.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (isDialogBackdropClick(dailyModal, event)) {
      cancelDailyOverlay();
      return;
    }
    if (target.closest('#daily-modal-close') || target.closest('#daily-cancel-btn')) {
      cancelDailyOverlay();
      return;
    }
    if (target.closest('#add-refund-btn')) {
      clearDailyError();
      openRefundNew();
      return;
    }
    const refundRow = target.closest<HTMLButtonElement>('[data-refund-key]');
    if (refundRow && dailyRefundsList?.contains(refundRow)) {
      clearDailyError();
      openRefundView(refundRow.dataset.refundKey ?? '');
    }
  });

  dailyForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void saveDailyFromOverlay();
  });

  dailyForm.addEventListener('input', (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('#refunds-list')) return;
    clearDailyError();
    updateLive();
  });

  refundModal.addEventListener('cancel', (event) => {
    // Ignore cancel events bubbling from child controls such as a cancelled file picker.
    if (event.target !== refundModal) return;
    event.preventDefault();
    cancelRefundDialog();
  });
  refundModal.addEventListener('close', syncBodyLock);
  refundModal.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (isDialogBackdropClick(refundModal, event)) {
      cancelRefundDialog();
      return;
    }
    const actionBtn = target.closest<HTMLButtonElement>('[data-refund-action]');
    if (actionBtn) {
      const action = actionBtn.dataset.refundAction;
      if (action === 'close') {
        cancelRefundDialog();
      } else if (action === 'cancel-edit') {
        cancelRefundDialog();
      } else if (action === 'edit') {
        openRefundEditFromView();
      } else if (action === 'delete-view') {
        void deleteViewedRefund();
      } else if (action === 'remove-attachment') {
        if (!refundState || refundState.mode !== 'edit') return;
        const attachmentId = actionBtn.dataset.attachmentId ?? '';
        if (!attachmentId) return;
        const working = refundState.working;
        releasePending([attachmentId], refundState.sessionPending);
        working.attachmentIds = working.attachmentIds.filter((id) => id !== attachmentId);
        delete working.attachmentPreviews[attachmentId];
        clearRefundError();
        renderRefundAttachmentBox();
      }
      return;
    }
    const thumb = target.closest<HTMLButtonElement>('[data-thumb-id]');
    if (thumb && refundState?.mode === 'view') {
      const draft = drafts.find((item) => item.key === refundState!.draftKey);
      if (!draft) return;
      const id = thumb.dataset.thumbId ?? '';
      const preview = draft.attachmentPreviews[id];
      if (!preview?.dataUrl) return;
      const isStore = draft.type === 'store';
      const index = draft.attachmentIds.indexOf(id);
      const alt = isStore
        ? `Receipt photo ${index + 1} for this till event`
        : `Attached image ${index + 1} for this platform refund`;
      openImageDialog(preview.dataUrl, alt);
    }
  });

  refundModal.addEventListener('submit', (event) => {
    event.preventDefault();
    void saveRefundDialog();
  });

  refundModal.addEventListener('input', (event) => {
    if (!refundState || refundState.mode !== 'edit') return;
    const target = event.target as HTMLInputElement | HTMLTextAreaElement;
    const field = target.dataset.field;
    if (!field) return;
    const working = refundState.working;
    if (field === 'amount') working.amount = target.value;
    else if (field === 'explanation') working.explanation = target.value;
    else if (field === 'orderNumber') working.orderNumber = target.value;
    clearRefundError();
  });

  refundModal.addEventListener('change', (event) => {
    if (!refundState || refundState.mode !== 'edit') return;
    const target = event.target as HTMLElement;
    const attachmentInput = target.closest<HTMLInputElement>('input[data-attachment-file]');
    if (attachmentInput) {
      const session = refundState;
      const files = [...(attachmentInput.files ?? [])];
      if (session.mode === 'edit' && files.length > 0) {
        void handleRefundFiles(session, files);
      }
      return;
    }
    const optionCheckbox = target.closest<HTMLInputElement>('input[data-field="options"]');
    if (optionCheckbox) {
      const working = refundState.working;
      const checked = new Set(
        [...refundModal.querySelectorAll<HTMLInputElement>('input[data-field="options"]:checked')].map(
          (input) => input.value,
        ),
      );
      working.options = TILL_EVENT_OPTIONS.filter((option) => checked.has(option));
      const summary = refundModal.querySelector<HTMLElement>('#refund-options-summary');
      if (summary) summary.textContent = tillOptionsSummary(working.options);
      clearRefundError();
      return;
    }
    const select = target.closest<HTMLSelectElement>('select[data-field]');
    if (!select) return;
    const working = refundState.working;
    if (select.dataset.field === 'type') {
      const nextType = select.value as RefundType;
      if (!(REFUND_TYPES as readonly string[]).includes(nextType) || nextType === working.type) return;
      detachWorkingAttachments(working, refundState.sessionPending);
      working.type = nextType;
      working.options = nextType === 'store' ? ['refund'] : [];
      working.status = 'disputed';
      working.explanation = '';
      working.orderNumber = '';
      select.blur();
      renderRefundForm();
      openRefundModal();
    } else if (select.dataset.field === 'status') {
      working.status = (PLATFORM_REFUND_STATUSES as readonly string[]).includes(select.value)
        ? (select.value as PlatformRefundStatus)
        : 'disputed';
      clearRefundError();
    }
  });

  imageDialog.addEventListener('cancel', (event) => {
    if (event.target !== imageDialog) return;
    event.preventDefault();
    closeImageDialog();
  });
  imageDialog.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (isDialogBackdropClick(imageDialog, event) || target.closest('#daily-image-close')) {
      closeImageDialog();
    }
  });

  weekCard.addEventListener('click', async (event) => {
    const target = event.target as HTMLElement;

    const shiftBtn = target.closest<HTMLButtonElement>('[data-week-shift]');
    if (shiftBtn) {
      if (shiftBtn.disabled) return;
      const shift = Number(shiftBtn.dataset.weekShift ?? '0');
      if (!Number.isFinite(shift) || shift === 0) return;
      const nextDate = addDays(ui.dailyDate, shift);
      if (isFutureWeek(nextDate, settings.weekStartsOn)) return;
      discardPendingUploads();
      ui.dailyDate = nextDate;
      ctx.render();
      return;
    }

    const pick = target.closest<HTMLButtonElement>('[data-pick]');
    if (pick) {
      const chosen = pick.dataset.pick ?? '';
      if (!isValidISODate(chosen)) return;
      openDailyOverlay(chosen, pick);
      return;
    }

    const del = target.closest<HTMLButtonElement>('[data-delete]');
    if (del) {
      const chosen = del.dataset.delete ?? '';
      if (!isDateEditable(chosen)) {
        showEditLockMessage();
        return;
      }
      const entry = data.entries[chosen];
      if (!entry) return;
      const label = formatDateFull(chosen);
      const ok = await confirmAction({
        title: 'Delete this daily summary?',
        message: `${label} will be removed permanently. This can’t be undone.`,
        eyebrow: 'Daily summary',
        confirmLabel: 'Delete summary',
        danger: true,
        icon: icons.trash,
      });
      if (!ok) return;
      const receiptIds = entry.refunds.flatMap(refundReceiptIds);
      delete data.entries[chosen];
      if (!(await ctx.save())) {
        data.entries[chosen] = entry;
        return;
      }
      if (receiptIds.length > 0) {
        void deleteReceipts(receiptIds).catch((error) => console.warn('Could not remove receipt', error));
      }
      if (chosen === ui.dailyDate) discardPendingUploads();
      ctx.render();
    }
  });
}
