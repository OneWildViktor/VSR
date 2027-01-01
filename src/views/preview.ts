import type { AppContext } from '../app';
import { addDays, isDateInWeek, isValidISODate, startOfWeek, todayISO } from '../dates';
import {
  esc,
  guardDialogBackdrop,
  isDialogBackdropClick,
  prefersReducedMotion,
} from '../dom';
import { isCrossDeviceLocked } from '../cross-device-lock';
import { shouldBackUpBeforeReport } from '../backup-status';
import { backupToDriveNow, getDriveState } from '../drive-backup';
import { hasKnownDriveConnection, uploadReportToDrive } from '../google-drive';
import { isOfflineMode } from '../offline-mode';
import { encryptionPasswordError } from '../password-policy';
import {
  hideDriveProgress,
  setDriveProgressContent,
  showDriveProgress,
} from '../drive-progress';
import {
  formatCompactMoney,
  formatDayMedium,
  formatDayOfMonth,
  formatDayShort,
  formatHours,
  formatInteger,
  formatMoney,
  formatSignedPercent,
  formatWeekRange,
  formatWeekdayShort,
} from '../format';
import { icons } from '../icons';
import {
  compareTakings,
  entryMetrics,
  missingCashReconciliationDates,
  summarizeWeek,
  type TakingsComparison,
  type WeekSummary,
} from '../metrics';
import { createBinaryFileUrl } from '../platform';
import { getReceipts } from '../database';
import {
  EXPIRED_ATTACHMENT_MESSAGE,
  isAttachmentExpired,
} from '../retention';
import { emptyWeeklyReport, refundReceiptIds } from '../store';
import { isTutorialMode } from '../tutorial-mode';
import {
  REFUND_STATUS_LABELS,
  REFUND_TYPES,
  REFUND_TYPE_LABELS,
  TILL_EVENT_OPTIONS,
  TILL_EVENT_OPTION_LABELS,
  type DailyEntry,
  type G4sCollection,
  type ReceiptRecord,
  type Refund,
  type WeeklyReport,
} from '../types';

const DASH = '—';

function buildChart(summary: WeekSummary, currency: string): string {
  const grossValues = summary.days.map((day) => (day.entry ? day.entry.grossSales : null));
  const maxGross = Math.max(0, ...grossValues.filter((value): value is number => value !== null));
  const scaleMax = maxGross > 0 ? maxGross * 1.15 : 1;

  const cols = summary.days
    .map((day, index) => {
      const gross = grossValues[index];
      const isBest =
        summary.bestDay !== null && day.entry !== null && summary.bestDay.date === day.date;
      const description = `${formatDayMedium(day.date)}: ${
        gross === null ? 'no entry' : `${formatMoney(gross, currency)} takings`
      }`;
      let bar = '<div class="chart-bar-wrap" style="height:0"></div>';
      if (gross !== null) {
        const pct = gross > 0 ? Math.max(2, (gross / scaleMax) * 100) : 2;
        bar = `<div class="chart-bar-wrap" style="height:${pct.toFixed(2)}%">
          <span class="chart-val">${esc(formatCompactMoney(gross, currency))}</span>
          <div class="chart-bar${isBest ? ' is-best' : ''}${gross <= 0 ? ' is-zero' : ''}"></div>
        </div>`;
      }
      return `<div class="chart-col${isBest ? ' is-best' : ''}${gross === null ? ' is-missing' : ''}" title="${esc(description)}">${bar}</div>`;
    })
    .join('');

  const labels = summary.days
    .map((day) => {
      const isBest =
        summary.bestDay !== null && day.entry !== null && summary.bestDay.date === day.date;
      const missing = day.entry === null;
      return `<span class="${isBest ? 'is-best ' : ''}${missing ? 'is-missing' : ''}">${esc(
        formatWeekdayShort(day.date),
      )}<b>${esc(formatDayOfMonth(day.date))}</b></span>`;
    })
    .join('');

  return `<div class="chart" role="img" aria-label="Takings by day for ${esc(
    formatWeekRange(summary.weekStart),
  )}">
    <div class="chart-plot">
      <div class="chart-grid" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span></div>
      <div class="chart-cols">${cols}</div>
    </div>
    <div class="chart-days" aria-hidden="true">${labels}</div>
  </div>`;
}

function dayCells(entry: DailyEntry | null, currency: string): string[] {
  if (!entry) return [DASH, DASH, DASH, DASH, DASH];
  const m = entryMetrics(entry);
  return [
    formatMoney(entry.grossSales, currency),
    m.averageOrderValue === null ? DASH : formatMoney(m.averageOrderValue, currency),
    formatInteger(entry.transactions),
    m.totalRefunds > 0 ? formatMoney(m.totalRefunds, currency) : DASH,
    entry.laborHours === null ? DASH : formatHours(entry.laborHours),
  ];
}

function buildTable(summary: WeekSummary, currency: string): string {
  const body = summary.days
    .map((day) => {
      const isBest =
        summary.bestDay !== null && day.entry !== null && summary.bestDay.date === day.date;
      const missing = day.entry === null;
      const cells = dayCells(day.entry, currency);
      const classes = [isBest ? 'is-best' : '', missing ? 'is-missing' : '']
        .filter(Boolean)
        .join(' ');
      return `<tr${classes ? ` class="${classes}"` : ''}>
        <td>${isBest ? '<span class="best-dot" aria-hidden="true"></span>' : ''}${esc(formatDayMedium(day.date))}${isBest ? '<span class="sr-only"> (best day)</span>' : ''}</td>
        ${cells.map((cell) => `<td>${esc(cell)}</td>`).join('')}
      </tr>`;
    })
    .join('');

  const totalCells = [
    formatMoney(summary.totalGross, currency),
    summary.averageOrderValue === null ? DASH : formatMoney(summary.averageOrderValue, currency),
    formatInteger(summary.totalTransactions),
    summary.totalRefunds > 0 ? formatMoney(summary.totalRefunds, currency) : DASH,
    summary.totalLaborHours === null ? DASH : formatHours(summary.totalLaborHours),
  ];

  return `<div class="table-wrap">
    <table class="data-table">
      <thead>
        <tr>
          <th scope="col">Day</th>
          <th scope="col">Takings</th>
          <th scope="col">AOV</th>
          <th scope="col">Orders</th>
          <th scope="col">Refunds</th>
          <th scope="col">Labour h</th>
        </tr>
      </thead>
      <tbody>${body}</tbody>
      <tfoot>
        <tr>
          <td>Total</td>
          ${totalCells.map((cell) => `<td>${esc(cell)}</td>`).join('')}
        </tr>
      </tfoot>
    </table>
  </div>`;
}

function expiredReceiptSlotHtml(id: string, extraClass = ''): string {
  return `<div class="refund-log-receipt is-expired${extraClass ? ` ${extraClass}` : ''}" data-receipt-slot="${esc(id)}" data-receipt-expired="true" title="${esc(EXPIRED_ATTACHMENT_MESSAGE)}"><span class="receipt-expired-placeholder">${icons.info}<span>14 weeks+ deleted</span></span></div>`;
}

function buildRefundLog(summary: WeekSummary, currency: string, today: string): string {
  const chips = REFUND_TYPES.map((type) => {
    const totals = summary.refunds.byType[type];
    const countWord = type === 'store' ? 'event' : 'refund';
    return `<div class="refund-chip">
      <span class="refund-chip-label">${esc(REFUND_TYPE_LABELS[type])}</span>
      <strong>${esc(formatMoney(totals.total, currency))}</strong>
      <span class="refund-chip-count">${totals.count} ${countWord}${totals.count === 1 ? '' : 's'}</span>
    </div>`;
  }).join('');

  const items: Array<{ date: string; refund: Refund }> = [];
  for (const day of summary.days) {
    for (const refund of day.entry?.refunds ?? []) items.push({ date: day.date, refund });
  }

  if (items.length === 0) {
    return `<div class="refund-chips">${chips}</div>
      <p class="refunds-none">No refunds or events recorded this week.</p>`;
  }

  const list = items
    .map(({ date, refund }) => {
      const isStore = refund.type === 'store';
      const attachmentIds = refundReceiptIds(refund);
      const orderNumber = isStore ? '' : refund.orderNumber.trim();
      const explanation = refund.explanation.trim();
      const explanationHtml = explanation
        ? `<p class="refund-log-explanation">${esc(explanation)}</p>`
        : isStore
          ? `<p class="refund-log-explanation">No explanation recorded.</p>`
          : '';
      const expired = isAttachmentExpired(date, today);
      const attachmentsHtml =
        attachmentIds.length > 0
          ? `<div class="refund-log-receipts">${attachmentIds
              .map((id) =>
                expired
                  ? expiredReceiptSlotHtml(id)
                  : `<div class="refund-log-receipt" data-receipt-slot="${esc(id)}"><span class="receipt-mini-placeholder">Loading image…</span></div>`,
              )
              .join('')}</div>`
          : '';
      const optionLabels = isStore
        ? TILL_EVENT_OPTIONS.filter((option) => refund.options.includes(option)).map(
            (option) => TILL_EVENT_OPTION_LABELS[option],
          )
        : [];
      return `<li class="refund-log-item">
        <div class="refund-log-main">
          <span class="refund-log-day">${esc(formatDayMedium(date))}</span>
          <span class="refund-log-type">${esc(REFUND_TYPE_LABELS[refund.type])}</span>
          ${
            isStore
              ? `<span class="refund-log-options">${esc(optionLabels.join(', ') || 'No options selected')}</span>`
              : `<span class="refund-log-order">${orderNumber ? `Order ${esc(orderNumber)}` : 'Order number not set'}</span><span class="status-pill status-${refund.status}">${esc(REFUND_STATUS_LABELS[refund.status])}</span>`
          }
          <strong class="refund-log-amount">${esc(formatMoney(refund.amount, currency))}</strong>
        </div>
        ${explanationHtml}
        ${attachmentsHtml}
      </li>`;
    })
    .join('');

  return `<div class="refund-chips">${chips}</div>
    <ul class="refund-log">${list}</ul>`;
}

function diffText(diff: number | null, pct: number | null, currency: string): string {
  if (diff === null) return DASH;
  const money = `${diff > 0 ? '+' : ''}${formatMoney(diff, currency)}`;
  if (pct === null) return money;
  return `${money} (${formatSignedPercent(pct)})`;
}

function buildComparisonCards(comparison: TakingsComparison, currency: string): string {
  const card = (
    label: string,
    value: number | null,
    diff: number | null,
    pct: number | null,
    sub: string,
  ): string => {
    const direction = diff === null || diff === 0 ? 'is-neutral' : diff > 0 ? 'is-up' : 'is-down';
    return `<div class="comparison-card">
      <span class="comparison-label">${esc(label)}</span>
      <strong class="comparison-value">${value === null ? DASH : esc(formatMoney(value, currency))}</strong>
      <span class="comparison-delta ${direction}">${esc(diffText(diff, pct, currency))}</span>
      <span class="comparison-sub">${esc(sub)}</span>
    </div>`;
  };

  return `<div class="comparison-grid" aria-label="Takings comparisons">
    ${card(
      'VS LAST WEEK',
      comparison.lastWeek.total,
      comparison.lastWeek.diff,
      comparison.lastWeek.pct,
      comparison.lastWeek.total === null ? 'No last-week data' : 'Last week total',
    )}
    ${card(
      'LAST 4 WEEKS AVG',
      comparison.last4Weeks.average,
      comparison.last4Weeks.diff,
      comparison.last4Weeks.pct,
      `Includes this week · ${comparison.last4Weeks.weeksCount} of 4 weeks recorded`,
    )}
    ${card(
      'LAST 13 WEEKS AVG',
      comparison.last13Weeks.average,
      comparison.last13Weeks.diff,
      comparison.last13Weeks.pct,
      `Including this week · ${comparison.last13Weeks.weeksCount} of 13 weeks recorded`,
    )}
  </div>`;
}

function buildCashCard(
  summary: WeekSummary,
  currency: string,
  g4sEnabled: boolean,
  today: string,
): string {
  const signed = (value: number | null): string =>
    value === null ? DASH : `${value > 0 ? '+' : ''}${formatMoney(value, currency)}`;
  const diffClass = (value: number | null): string =>
    value === null ? 'is-empty' : value > 0 ? 'cash-over' : value < 0 ? 'cash-short' : 'cash-even';

  const rows = summary.days
    .map((day) => {
      const entry = day.entry;
      const expected = entry?.expectedCash ?? null;
      const actual = entry?.actualCash ?? null;
      const variance = expected !== null && actual !== null ? actual - expected : null;
      return `<tr${entry === null ? ' class="is-missing"' : ''}>
        <td>${esc(formatDayMedium(day.date))}</td>
        <td>${expected === null ? DASH : esc(formatMoney(expected, currency))}</td>
        <td>${actual === null ? DASH : esc(formatMoney(actual, currency))}</td>
        <td class="${diffClass(variance)}">${esc(signed(variance))}</td>
      </tr>`;
    })
    .join('');

  const totalVariance = summary.cashVarianceTotal;
  return `<section class="card cash-card" aria-label="Cash reconciliation">
    <div class="card-head">
      <div>
        <h2>Cash reconciliation</h2>
        <p class="muted">Expected vs actual cash at the till</p>
      </div>
    </div>
    <div class="table-wrap">
      <table class="data-table cash-table">
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Expected cash</th>
            <th scope="col">Actual cash</th>
            <th scope="col">Over / short</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
        <tfoot>
          <tr>
            <td>Total</td>
            <td>${summary.expectedCashTotal === null ? DASH : esc(formatMoney(summary.expectedCashTotal, currency))}</td>
            <td>${summary.actualCashTotal === null ? DASH : esc(formatMoney(summary.actualCashTotal, currency))}</td>
            <td class="${diffClass(totalVariance)}">${esc(signed(totalVariance))}</td>
          </tr>
        </tfoot>
      </table>
    </div>
    ${g4sEnabled ? buildG4sSummary(summary.g4sCollection, currency, summary.weekStart, today) : ''}
  </section>`;
}

function buildPostOfficeCard(
  summary: WeekSummary,
  currency: string,
  postOfficeEnabled: boolean,
): string {
  if (!postOfficeEnabled) return '';
  const deposits = summary.days
    .filter((day) => day.entry !== null && day.entry.postOfficeDeposit !== null)
    .map((day) => ({ date: day.date, amount: day.entry!.postOfficeDeposit as number }));
  if (deposits.length === 0) return '';
  return `<section class="card po-card" aria-label="Post Office Deposits">
    <div class="card-head">
      <div>
        <h2>Post Office Deposits</h2>
      </div>
    </div>
    <div class="po-deposits">
      <div class="po-deposit-grid">
        ${deposits
          .map(
            (deposit) => `<div class="po-deposit-card">
              <span class="po-deposit-date">${esc(formatDayMedium(deposit.date))}</span>
              <strong class="po-deposit-amount">${esc(formatMoney(deposit.amount, currency))}</strong>
            </div>`,
          )
          .join('')}
      </div>
      <div class="po-deposit-total">
        <span>Total Post Office deposits</span>
        <strong>${esc(summary.totalPostOfficeDeposits === null ? DASH : formatMoney(summary.totalPostOfficeDeposits, currency))}</strong>
      </div>
    </div>
  </section>`;
}

function buildG4sSummary(
  collection: G4sCollection | null,
  currency: string,
  weekStart: string,
  today: string,
): string {
  if (!collection) {
    return `<div class="g4s-line g4s-structured">
      <div class="g4s-info">
        <span class="g4s-label">G4S weekly collection</span>
        <strong class="g4s-none">Not recorded</strong>
        <span class="g4s-meta">No courier collection logged for this week.</span>
      </div>
    </div>`;
  }
  const receiptDate = collection.date || weekStart;
  const receiptExpired =
    collection.receiptId !== null && isAttachmentExpired(receiptDate, today);
  const missing: string[] = [];
  if (!collection.date) missing.push('date missing');
  if (collection.amount === null) missing.push('amount missing');
  if (!collection.receiptId) missing.push('receipt missing');
  const metaParts = [
    collection.date ? formatDayMedium(collection.date) : 'Date missing',
    ...(collection.amount === null ? ['Amount missing'] : []),
    ...(!collection.receiptId ? ['Receipt missing'] : []),
    ...(receiptExpired ? ['Receipt deleted after 14 weeks'] : []),
  ];
  const meta = metaParts.join(' · ');
  const receiptSlot = collection.receiptId
    ? receiptExpired
      ? expiredReceiptSlotHtml(collection.receiptId, 'g4s-receipt-slot')
      : `<div class="refund-log-receipt g4s-receipt-slot" data-receipt-slot="${esc(collection.receiptId)}"><span class="receipt-mini-placeholder">Loading image…</span></div>`
    : `<span class="g4s-receipt-missing">No receipt photo</span>`;
  return `<div class="g4s-line g4s-structured${missing.length > 0 ? ' is-incomplete' : ''}">
    <div class="g4s-info">
      <span class="g4s-label">G4S weekly collection</span>
      <strong>${collection.amount === null ? DASH : esc(formatMoney(collection.amount, currency))}</strong>
      <span class="g4s-meta">${esc(meta)}</span>
    </div>
    ${receiptSlot}
  </div>`;
}

let closeImageOverlay: (() => void) | null = null;

function openAttachmentOverlay(contentHtml: string, label: string): void {
  closeImageOverlay?.();
  const overlay = document.createElement('div');
  overlay.className = 'image-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', label);
  overlay.innerHTML = `<button type="button" class="image-overlay-close" aria-label="Close attachment preview" title="Close">${icons.x}</button>${contentHtml}`;
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') close();
  };
  const close = (): void => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    if (closeImageOverlay === close) closeImageOverlay = null;
  };
  closeImageOverlay = close;
  overlay.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (target === overlay || target.closest('.image-overlay-close')) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
  overlay.querySelector<HTMLButtonElement>('.image-overlay-close')?.focus();
}

function openImageOverlay(src: string, alt: string): void {
  openAttachmentOverlay(
    `<img class="image-overlay-img" src="${esc(src)}" alt="${esc(alt)}">`,
    'Attachment preview',
  );
}

function openExpiredAttachmentOverlay(): void {
  openAttachmentOverlay(
    `<div class="image-overlay-placeholder" role="document">
      <span class="image-overlay-placeholder-icon" aria-hidden="true">${icons.info}</span>
      <strong>Attachment deleted</strong>
      <p>${esc(EXPIRED_ATTACHMENT_MESSAGE)}</p>
    </div>`,
    'Deleted attachment',
  );
}

interface PreviewIssue {
  section: string;
  message: string;
}

export function renderPreview(root: HTMLElement, ctx: AppContext): void {
  const { data, ui } = ctx;
  const tutorialMode = isTutorialMode();
  const offlineMode = isOfflineMode();
  const driveConnected =
    !offlineMode &&
    !tutorialMode &&
    (getDriveState().connected === true || hasKnownDriveConnection());
  const settings = data.settings;
  const currency = settings.currency;
  const today = todayISO();
  const weekStart = startOfWeek(
    isValidISODate(ui.weeklyWeekStart) ? ui.weeklyWeekStart : today,
    settings.weekStartsOn,
  );
  ui.weeklyWeekStart = weekStart;

  const summary = summarizeWeek(data, weekStart);
  const comparison = compareTakings(data, weekStart);
  const savedReport: WeeklyReport = data.weeklyReports[weekStart] ?? emptyWeeklyReport();
  const report = data.weeklyReports[weekStart];
  const hasEntries = summary.recordedDays > 0;
  const hasTakingsData = summary.totalTakings !== null;
  const hasPassword = settings.pdfPassword.trim().length > 0;
  const missingCashDates = missingCashReconciliationDates(summary);
  const weekLabel = formatWeekRange(weekStart);
  const isCurrentWeek = startOfWeek(today, settings.weekStartsOn) === weekStart;

  const issues: PreviewIssue[] = [];
  if (
    (report?.incidences ?? []).some(
      (item) => item.details.trim() === '' || !isDateInWeek(item.date, weekStart),
    )
  ) {
    issues.push({ section: 'incidences', message: 'Incidences: add details for each entry.' });
  }
  if ((report?.staff ?? []).some((item) => item.details.trim() === '')) {
    issues.push({
      section: 'staff',
      message: 'Staff Updates: add performance and scheduling notes for each entry.',
    });
  }
  if ((report?.requests ?? []).some((item) => item.details.trim() === '')) {
    issues.push({ section: 'requests', message: 'Requests: add details for each entry.' });
  }
  if (
    (report?.maintenance ?? []).some(
      (item) => (item.ticket.trim() === '') !== (item.details.trim() === ''),
    )
  ) {
    issues.push({
      section: 'maintenance',
      message: 'Outstanding maintenance: each entry needs both a ticket number and details.',
    });
  }

  const setupIssues: string[] = [];
  if (settings.storeName.trim() === '') setupIssues.push('Store name is missing.');
  if (settings.managerName.trim() === '') setupIssues.push('Manager name is missing.');

  const provisionalWarning =
    missingCashDates.length > 0
      ? `<div class="callout warn preview-callout provisional-callout" role="note">
           ${icons.alert}
           <div>
             <strong>Provisional report</strong>
             <p>Cash reconciliation missing for ${missingCashDates.map((date) => esc(formatDayMedium(date))).join(', ')} (expected on definitive report).</p>
           </div>
         </div>`
      : '';

  const issuesWarning =
    issues.length > 0
      ? `<div class="callout warn preview-callout" role="note">
           ${icons.alert}
           <div>
             <strong>Some report sections need attention</strong>
             <ul class="preview-issue-list">
               ${issues.map((issue) => `<li>${esc(issue.message)}</li>`).join('')}
             </ul>
             <button type="button" class="btn small soft" data-goto-weekly>Open Weekly report</button>
           </div>
         </div>`
      : '';

  const delta = (() => {
    const lw = comparison.lastWeek;
    if (lw.total === null || comparison.current === null) {
      return '<span class="delta-pill neutral">No previous-week data</span>';
    }
    if (lw.total === 0) {
      return '<span class="delta-pill neutral">Previous week had no takings</span>';
    }
    if (lw.pct !== null && lw.diff !== null) {
      const up = lw.pct >= 0;
      const percent = `${Math.abs(lw.pct).toFixed(1)}%`;
      return `<span class="delta-pill ${up ? 'up' : 'down'}"><span aria-hidden="true">${
        up ? '▲' : '▼'
      }</span>${esc(percent)}</span><span class="delta-note">vs ${esc(
        formatMoney(lw.total, currency),
      )} last week</span>`;
    }
    return '<span class="delta-pill neutral">Previous week comparison</span>';
  })();

  const currentTotal = comparison.current;

  root.innerHTML = `
    <section class="page-head preview-head">
      <div class="preview-heading">
        <p class="eyebrow">Review &amp; export</p>
      </div>
      <div class="preview-actions">
        <div class="preview-generate">
          <button type="button" class="btn primary" id="generate-pdf">${hasPassword ? icons.lock : icons.download}<span>Generate report</span></button>
          <span class="hint preview-generate-hint">A4 PDF · choose encryption when generating</span>
          <p class="form-error preview-generate-error" id="preview-generate-error" role="alert" hidden></p>
        </div>
      </div>
    </section>

    ${provisionalWarning}
    ${issuesWarning}

    <div class="week-toolbar" aria-label="Choose week">
      <div class="week-picker">
        <button type="button" class="icon-btn" id="prev-week" aria-label="Previous week" title="Previous week">${icons.chevronLeft}</button>
        <input type="date" id="week-date-input" value="${weekStart}" aria-label="Pick any day to show its week">
        <button type="button" class="icon-btn" id="next-week" aria-label="Next week" title="Next week">${icons.chevronRight}</button>
      </div>
      <button type="button" class="btn ghost small" id="this-week" ${isCurrentWeek ? 'disabled' : ''}>This week</button>
      <div class="week-info">
        <span class="week-caption">Week of</span>
        <strong>${esc(weekLabel)}</strong>
      </div>
    </div>

    <div id="preview-content"></div>
    <div class="preview-back-to-top">
      <button type="button" class="btn ghost" id="back-to-top">${icons.chevronUp}<span>Back to the top</span></button>
    </div>
    ${
      tutorialMode
        ? `<div class="tutorial-generating-overlay" id="tutorial-generating-overlay" hidden role="status" aria-live="polite" aria-atomic="true">
             <div class="drive-progress-panel">
               <div class="drive-progress-head">
                 <span class="drive-progress-icon" aria-hidden="true">${icons.report}</span>
                 <div class="drive-progress-copy">
                   <p class="drive-progress-title">Generating report</p>
                   <p class="drive-progress-hint">Building your PDF report…</p>
                 </div>
               </div>
               <div class="drive-progress-track" aria-hidden="true"><span></span></div>
             </div>
           </div>`
        : ''
    }

    <dialog id="report-ready-dialog" class="backup-dialog report-ready-dialog" aria-labelledby="report-ready-title">
      <div class="backup-dialog-card">
        <div class="backup-dialog-head">
          <div>
            <p class="eyebrow">Report ready</p>
            <h2 id="report-ready-title">Your report is ready</h2>
          </div>
          <button type="button" class="icon-btn" id="report-ready-close" aria-label="Close report options" title="Close">${icons.x}</button>
        </div>
        <p class="muted" id="report-ready-details"></p>
        <p class="hint report-ready-drive-status" id="report-ready-drive-status" role="status" aria-live="polite" hidden></p>
        <div class="backup-dialog-actions setup-dialog-actions">
          <a class="btn primary" id="report-ready-download">${icons.download}<span>Download PDF</span></a>
        </div>
      </div>
    </dialog>

    <dialog id="setup-dialog" class="backup-dialog setup-dialog" aria-labelledby="setup-dialog-title">
      <div class="backup-dialog-card">
        <div class="backup-dialog-head">
          <div>
            <p class="eyebrow">Before generating</p>
            <h2 id="setup-dialog-title">Finish your report setup</h2>
          </div>
          <button type="button" class="icon-btn" id="setup-dialog-close" aria-label="Close setup checklist" title="Close">${icons.x}</button>
        </div>
        <p class="muted">A few details are needed before the report can be generated. You can open Settings to add them, or generate a test report anyway.</p>
        ${
          setupIssues.length > 0
            ? `<ul class="setup-checklist">
                 ${setupIssues.map((item) => `<li>${esc(item)}</li>`).join('')}
               </ul>`
            : ''
        }
        <div class="backup-dialog-actions setup-dialog-actions">
          <button type="button" class="btn ghost" id="setup-cancel">Cancel</button>
          <button type="button" class="btn ghost" id="setup-generate-anyway">Generate anyway</button>
          <button type="button" class="btn primary" id="setup-open-settings">Open settings</button>
        </div>
      </div>
    </dialog>

    <dialog id="pdf-encryption-dialog" class="backup-dialog setup-dialog" aria-labelledby="pdf-encryption-title">
      <form class="backup-dialog-card" id="pdf-encryption-form" novalidate>
        <div class="backup-dialog-head">
          <div>
            <p class="eyebrow">Before generating</p>
            <h2 id="pdf-encryption-title">Encrypt this PDF?</h2>
          </div>
          <button type="button" class="icon-btn" id="pdf-encryption-close" aria-label="Cancel generating" title="Cancel">${icons.x}</button>
        </div>
        <p class="muted">Choose whether this PDF should require your encryption password to open.</p>
        ${
          hasPassword
            ? '<p class="hint">Your saved encryption password will be used to encrypt this PDF.</p>'
            : `<div class="field" id="pdf-encryption-password-field">
                 <label for="pdf-encryption-password">Encryption password <span class="label-note">for encrypted PDFs</span></label>
                 <input class="input" id="pdf-encryption-password" type="password" maxlength="256" autocomplete="new-password" spellcheck="false" autocapitalize="off" placeholder="Enter an encryption password">
                 <p class="hint">Only needed if you choose encryption. It will be saved for future PDFs and backups.</p>
               </div>`
        }
        <p class="form-error" id="pdf-encryption-error" role="alert" hidden></p>
        <div class="backup-dialog-actions setup-dialog-actions">
          <button type="button" class="btn ghost" id="pdf-encryption-no">No encryption</button>
          <button type="submit" class="btn primary" id="pdf-encryption-yes">Encrypt PDF</button>
        </div>
      </form>
    </dialog>
  `;

  const content = root.querySelector<HTMLDivElement>('#preview-content')!;
  const weekDateInput = root.querySelector<HTMLInputElement>('#week-date-input')!;
  const prevBtn = root.querySelector<HTMLButtonElement>('#prev-week')!;
  const nextBtn = root.querySelector<HTMLButtonElement>('#next-week')!;
  const thisWeekBtn = root.querySelector<HTMLButtonElement>('#this-week')!;

  const goToWeek = (start: string): void => {
    ui.weeklyWeekStart = start;
    ctx.render();
  };
  const goToWeekly = (section?: string): void => {
    if (section) ui.weeklySection = section;
    ctx.navigate('weekly');
  };
  const goToDaily = (): void => {
    ui.dailyDate = isDateInWeek(today, weekStart) ? today : weekStart;
    ctx.navigate('daily');
  };

  prevBtn.addEventListener('click', () => goToWeek(addDays(weekStart, -7)));
  nextBtn.addEventListener('click', () => goToWeek(addDays(weekStart, 7)));
  thisWeekBtn.addEventListener('click', () => {
    const current = startOfWeek(today, settings.weekStartsOn);
    if (current !== weekStart) goToWeek(current);
  });
  weekDateInput.addEventListener('change', () => {
    const picked = weekDateInput.value;
    if (!isValidISODate(picked)) return;
    goToWeek(startOfWeek(picked, settings.weekStartsOn));
  });

  root.querySelectorAll<HTMLElement>('[data-goto-weekly]').forEach((button) => {
    button.addEventListener('click', () => goToWeekly());
  });

  if (!hasEntries && !hasTakingsData) {
    content.innerHTML = `
      <section class="card empty-card">
        <div class="empty-icon" aria-hidden="true">${icons.calendar}</div>
        <h2>No summaries for this week yet</h2>
        <p>Log daily takings, orders, cash reconciliation, refunds and events for ${esc(weekLabel)} to preview your weekly report. For a previous week, enter its total weekly takings in Weekly.</p>
        <div class="empty-actions">
          <button type="button" class="btn primary" id="add-day-btn">${icons.plus}<span>Add a daily summary</span></button>
          ${
            comparison.lastWeek.total !== null
              ? `<button type="button" class="btn ghost" id="prev-data-btn">${icons.chevronLeft}<span>View previous week</span></button>`
              : ''
          }
          <button type="button" class="btn ghost" data-goto-weekly>${icons.edit}<span>Edit weekly report</span></button>
        </div>
      </section>
    `;
    content.querySelector<HTMLButtonElement>('#add-day-btn')?.addEventListener('click', goToDaily);
    content.querySelector<HTMLButtonElement>('#prev-data-btn')?.addEventListener('click', () => {
      goToWeek(addDays(weekStart, -7));
    });
    content.querySelector<HTMLButtonElement>('[data-goto-weekly]')?.addEventListener('click', () => {
      goToWeekly();
    });
  } else if (!hasEntries) {
    content.innerHTML = `
      <section class="summary-strip" aria-label="Week summary">
        <div class="summary-main">
          <span class="summary-label">Total weekly takings · ${esc(weekLabel)}</span>
          <strong class="summary-value">${currentTotal === null ? DASH : esc(formatMoney(currentTotal, currency))}</strong>
          <div class="summary-delta">${delta}</div>
        </div>
        <dl class="summary-meta">
          <div>
            <dt>Week type</dt>
            <dd>Total only</dd>
          </div>
          <div>
            <dt>Days recorded</dt>
            <dd>${summary.recordedDays}<span>/ 7</span></dd>
          </div>
        </dl>
      </section>
      ${buildComparisonCards(comparison, currency)}
      <section class="card total-only-card">
        <div class="card-head with-icon">
          <span class="icon-tile" aria-hidden="true">${icons.info}</span>
          <div>
            <h2>Weekly total only</h2>
            <p class="muted">This week has a weekly total but no daily summaries, so the comparisons use that total.</p>
          </div>
        </div>
        ${
          !savedReport.incomplete
            ? `<div class="empty-actions"><button type="button" class="btn primary" id="add-day-btn">${icons.plus}<span>Add a daily summary</span></button></div>`
            : ''
        }
      </section>
    `;
    content.querySelector<HTMLButtonElement>('#add-day-btn')?.addEventListener('click', goToDaily);
  } else {
    const simpleKpi = (label: string, value: string): string =>
      `<div class="kpi"><span class="kpi-label">${esc(label)}</span><strong class="kpi-value${
        value === DASH ? ' is-empty' : ''
      }">${esc(value)}</strong></div>`;

    const labourHoursValue =
      summary.totalLaborHours === null ? DASH : formatHours(summary.totalLaborHours);
    let labourCostHtml: string;
    if (summary.totalPayrollCost === null) {
      labourCostHtml = `<span class="kpi-labour-cost is-empty">Add payroll cost</span>`;
    } else if (summary.totalTakings === null || summary.totalTakings <= 0) {
      labourCostHtml = `<span class="kpi-labour-cost is-empty">Takings needed</span>`;
    } else if (summary.labourCostPct !== null) {
      const costClass =
        summary.labourCostPct > 21 ? ' is-high' : summary.labourCostPct < 21 ? ' is-low' : '';
      labourCostHtml = `<span class="kpi-labour-cost${costClass}"><strong>${summary.labourCostPct.toFixed(1)}%</strong><small>labour cost</small></span>`;
    } else {
      labourCostHtml = `<span class="kpi-labour-cost is-empty">Takings needed</span>`;
    }
    const labourKpiHtml = `<div class="kpi kpi-labour">
      <span class="kpi-label">Labour hours</span>
      <div class="kpi-labour-row">
        <strong class="kpi-value${labourHoursValue === DASH ? ' is-empty' : ''}">${esc(labourHoursValue)}</strong>
        ${labourCostHtml}
      </div>
    </div>`;

    const kpiHtml = [
      simpleKpi('Refunds', formatMoney(summary.totalRefunds, currency)),
      simpleKpi('Total orders', formatInteger(summary.totalTransactions)),
      simpleKpi(
        'AOV',
        summary.averageOrderValue === null
          ? DASH
          : formatMoney(summary.averageOrderValue, currency),
      ),
      labourKpiHtml,
      simpleKpi(
        'Sales / labour hour',
        summary.salesPerLaborHour === null
          ? DASH
          : formatMoney(summary.salesPerLaborHour, currency),
      ),
    ].join('');

    const bestDay = summary.bestDay;
    const bestMetaHtml = bestDay
      ? `<dd>${esc(formatDayShort(bestDay.date))}<span>${esc(
          formatCompactMoney(bestDay.grossSales, currency),
        )}</span></dd>`
      : `<dd>${DASH}</dd>`;

    const notedDays = summary.days.filter(
      (day) => day.entry !== null && day.entry.notes.trim() !== '',
    );
    const notesHtml =
      notedDays.length > 0
        ? `<section class="card notes-card" aria-label="Daily summaries and events">
             <div class="card-head">
               <div>
                 <h2>Daily summaries &amp; events</h2>
                 <p class="muted">${notedDays.length} ${notedDays.length === 1 ? 'day' : 'days'} with notes · also included in the PDF</p>
               </div>
             </div>
             <ul class="notes-list">
               ${notedDays
                 .map((day) => {
                   const entry = day.entry as DailyEntry;
                   const metrics = entryMetrics(entry);
                   const metricParts: string[] = [];
                   if (entry.grossSales > 0) {
                     metricParts.push(formatMoney(entry.grossSales, currency));
                     if (metrics.averageOrderValue !== null) {
                       metricParts.push(`${formatMoney(metrics.averageOrderValue, currency)} AOV`);
                     }
                   }
                   const metricsHtml =
                     metricParts.length > 0
                       ? `<span class="note-day-metrics">${esc(metricParts.join('  ·  '))}</span>`
                       : '';
                   return `<li class="note-item">
                     <span class="note-day">
                       <span class="note-day-date">${esc(formatDayMedium(day.date))}</span>
                       ${metricsHtml}
                     </span>
                     <p>${esc(entry.notes.trim())}</p>
                   </li>`;
                 })
                 .join('')}
             </ul>
           </section>`
        : '';

    content.innerHTML = `
      <section class="summary-strip" aria-label="Week summary">
        <div class="summary-main">
          <span class="summary-label">Total weekly takings · ${esc(weekLabel)}</span>
          <strong class="summary-value">${summary.totalTakings === null ? DASH : esc(formatMoney(summary.totalTakings, currency))}</strong>
          <div class="summary-delta">${delta}</div>
        </div>
        <dl class="summary-meta">
          <div>
            <dt>Days recorded</dt>
            <dd>${summary.recordedDays}<span>/ 7</span></dd>
          </div>
          <div>
            <dt>Best day</dt>
            ${bestMetaHtml}
          </div>
          <div>
            <dt>Refunds logged</dt>
            <dd>${esc(formatMoney(summary.totalRefunds, currency))}</dd>
          </div>
        </dl>
      </section>

      ${buildComparisonCards(comparison, currency)}

      <div class="kpi-grid">${kpiHtml}</div>

      <div class="preview-stack">
        <section class="card chart-card" aria-label="Takings by day">
          <div class="card-head">
            <div>
              <h2>Takings by day</h2>
              <p class="muted">${
                bestDay
                  ? `Best day: ${esc(formatDayMedium(bestDay.date))} · ${esc(
                      formatCompactMoney(bestDay.grossSales, currency),
                    )} takings`
                  : 'Daily takings'
              }</p>
            </div>
          </div>
          ${buildChart(summary, currency)}
        </section>

        <section class="card table-card" aria-label="Daily breakdown">
          <div class="card-head">
            <div>
              <h2>Daily breakdown</h2>
              <p class="muted">${summary.recordedDays} of 7 days recorded · missing days are shown as —</p>
            </div>
          </div>
          ${buildTable(summary, currency)}
          <p class="table-scroll-hint">Swipe the table sideways to see every column →</p>
        </section>

        ${buildCashCard(summary, currency, settings.g4sEnabled, today)}

        ${buildPostOfficeCard(summary, currency, settings.postOfficeEnabled)}

        <section class="card refunds-card" aria-label="Refunds and events this week">
          <div class="card-head">
            <div>
              <h2>Refunds &amp; events this week</h2>
              <p class="muted">${summary.refunds.count} refund${summary.refunds.count === 1 ? '' : 's'} logged</p>
            </div>
          </div>
          ${buildRefundLog(summary, currency, today)}
        </section>

        ${notesHtml}
      </div>
    `;
  }

  const hydrateRefundReceipts = async (): Promise<void> => {
    const slots = [...content.querySelectorAll<HTMLElement>('[data-receipt-slot]')];
    if (slots.length === 0) return;
    const loadableSlots = slots.filter(
      (slot) => slot.dataset.receiptExpired !== 'true',
    );
    const ids = [
      ...new Set(loadableSlots.map((slot) => slot.dataset.receiptSlot ?? '').filter(Boolean)),
    ];
    let records = new Map<string, ReceiptRecord>();
    if (ids.length > 0) {
      try {
        records = await getReceipts(ids);
      } catch (error) {
        console.warn('Could not load receipt photos', error);
      }
    }
    const bindOpen = (slot: HTMLElement, open: () => void, ariaLabel: string): void => {
      slot.classList.add('is-clickable');
      slot.tabIndex = 0;
      slot.setAttribute('role', 'button');
      slot.setAttribute('aria-label', ariaLabel);
      slot.addEventListener('click', open);
      slot.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open();
        }
      });
    };
    for (const slot of slots) {
      if (!slot.isConnected) continue;
      if (slot.dataset.receiptExpired === 'true') {
        bindOpen(slot, openExpiredAttachmentOverlay, EXPIRED_ATTACHMENT_MESSAGE);
        continue;
      }
      const record = records.get(slot.dataset.receiptSlot ?? '');
      if (record) {
        const img = document.createElement('img');
        img.className = 'receipt-mini';
        img.src = record.dataUrl;
        img.alt = 'Refund receipt or attachment';
        img.loading = 'lazy';
        slot.replaceChildren(img);
        bindOpen(
          slot,
          () => openImageOverlay(record.dataUrl, record.name || 'Refund receipt or attachment'),
          `View ${record.name || 'attachment'} in larger view`,
        );
      } else {
        const span = document.createElement('span');
        span.className = 'receipt-missing';
        span.textContent = 'Image missing';
        slot.replaceChildren(span);
      }
    }
  };

  root.querySelector<HTMLButtonElement>('#back-to-top')?.addEventListener('click', () => {
    window.scrollTo({
      top: 0,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  });
  const generateBtn = root.querySelector<HTMLButtonElement>('#generate-pdf')!;
  const generateError = root.querySelector<HTMLParagraphElement>('#preview-generate-error')!;
  const clearGenerateError = (): void => {
    generateError.hidden = true;
    generateError.textContent = '';
  };
  const showGenerateError = (message: string): void => {
    generateError.textContent = message;
    generateError.hidden = false;
  };
  const reportDialog = root.querySelector<HTMLDialogElement>('#report-ready-dialog')!;
  const reportDetails = root.querySelector<HTMLParagraphElement>('#report-ready-details')!;
  const reportDriveStatus = root.querySelector<HTMLParagraphElement>('#report-ready-drive-status')!;
  const reportDownloadLink = root.querySelector<HTMLAnchorElement>('#report-ready-download')!;
  const setupDialog = root.querySelector<HTMLDialogElement>('#setup-dialog')!;
  const encryptionDialog = root.querySelector<HTMLDialogElement>('#pdf-encryption-dialog')!;
  guardDialogBackdrop(reportDialog);
  guardDialogBackdrop(setupDialog);
  guardDialogBackdrop(encryptionDialog);

  let reportPdfUrl: string | null = null;

  const closeReportDialog = (): void => {
    if (reportDialog.open) reportDialog.close();
  };
  const closeSetupDialog = (): void => {
    if (setupDialog.open) setupDialog.close();
  };
  const closeEncryptionDialog = (): void => {
    if (encryptionDialog.open) encryptionDialog.close();
  };

  const encryptionForm = root.querySelector<HTMLFormElement>('#pdf-encryption-form')!;
  const encryptionPasswordInput = root.querySelector<HTMLInputElement>('#pdf-encryption-password');
  const encryptionError = root.querySelector<HTMLParagraphElement>('#pdf-encryption-error')!;
  const encryptionSubmit = root.querySelector<HTMLButtonElement>('#pdf-encryption-yes')!;
  const encryptionNo = root.querySelector<HTMLButtonElement>('#pdf-encryption-no')!;
  const encryptionClose = root.querySelector<HTMLButtonElement>('#pdf-encryption-close')!;
  let passwordSetDuringEncryption = false;

  const clearEncryptionError = (): void => {
    encryptionError.hidden = true;
    encryptionError.textContent = '';
    encryptionPasswordInput?.closest('.field')?.classList.remove('has-error');
    encryptionPasswordInput?.removeAttribute('aria-invalid');
  };

  const showEncryptionError = (message: string, input?: HTMLInputElement | null): void => {
    clearEncryptionError();
    encryptionError.textContent = message;
    encryptionError.hidden = false;
    if (!input) return;
    input.setAttribute('aria-invalid', 'true');
    input.closest('.field')?.classList.add('has-error');
    input.focus();
  };

  encryptionPasswordInput?.addEventListener('input', clearEncryptionError);

  const openPdfEncryptionDialog = (): void => {
    clearEncryptionError();
    if (encryptionPasswordInput) encryptionPasswordInput.value = '';
    if (!encryptionDialog.open) encryptionDialog.showModal();
    document.body.classList.add('modal-open');
    requestAnimationFrame(() => (encryptionPasswordInput ?? encryptionSubmit).focus());
  };

  const generateReport = async (encryptPdf: boolean): Promise<void> => {
    if (generateBtn.disabled) return;
    clearGenerateError();
    const originalMarkup = generateBtn.innerHTML;
    generateBtn.disabled = true;
    const tutorialGenerating = root.querySelector<HTMLDivElement>(
      '#tutorial-generating-overlay',
    );
    const generationStartedAt = performance.now();

    try {
      if (tutorialMode) {
        if (tutorialGenerating) tutorialGenerating.hidden = false;
      } else {
        showDriveProgress(
          'report',
          'Generating report',
          driveConnected ? 'Building and saving your PDF report…' : 'Building your PDF report…',
        );
      }

      if (
        !tutorialMode &&
        shouldBackUpBeforeReport(getDriveState(), {
          offline: offlineMode,
          tutorial: tutorialMode,
          hasPassword: ctx.data.settings.pdfPassword.trim() !== '',
        })
      ) {
        try {
          const result = await backupToDriveNow({ allowUpdate: false });
          if (result === 'restored') return;
          if (result === 'paused' && isCrossDeviceLocked()) return;
        } catch (error) {
          console.error(error);
        }
      }

      generateBtn.classList.add('is-busy');
      generateBtn.innerHTML = `${icons.spinner}<span>Building your report…</span>`;

      // pdf-lib is large, so it is loaded on demand the first time a report is generated.
      const { buildWeeklyReportPdf, weeklyReportFilename } = await import('../report');

      const receiptIds = new Set<string>();
      for (const day of summary.days) {
        for (const refund of day.entry?.refunds ?? []) {
          for (const id of refundReceiptIds(refund)) receiptIds.add(id);
        }
      }
      const g4sReceiptId = ctx.data.weeklyReports[weekStart]?.g4sCollection?.receiptId;
      if (g4sReceiptId) receiptIds.add(g4sReceiptId);
      let receipts = new Map<string, ReceiptRecord>();
      if (receiptIds.size > 0) {
        try {
          receipts = await getReceipts([...receiptIds]);
        } catch (error) {
          console.warn('Could not load receipt photos for the PDF', error);
        }
      }

      const bytes = await buildWeeklyReportPdf(ctx.data, weekStart, {
        receipts,
        encrypt: encryptPdf,
        skipPasswordPolicy: tutorialMode,
      });
      if (tutorialMode) {
        const remaining = 650 - (performance.now() - generationStartedAt);
        if (remaining > 0) {
          await new Promise((resolve) => window.setTimeout(resolve, remaining));
        }
        if (tutorialGenerating) tutorialGenerating.hidden = true;
      }
      const filename = weeklyReportFilename(ctx.data, weekStart);
      if (reportPdfUrl) URL.revokeObjectURL(reportPdfUrl);
      reportPdfUrl = createBinaryFileUrl(bytes, 'application/pdf');

      let driveReportStatus: { tone: 'success' | 'error'; text: string } | null = null;
      if (driveConnected) {
        if (!tutorialMode) {
          setDriveProgressContent(
            'report',
            'Generating report',
            'Saving your report to Google Drive…',
          );
        }
        try {
          await uploadReportToDrive(filename, bytes);
          driveReportStatus = {
            tone: 'success',
            text: 'Saved to Google Drive in “VSR Backups / Saved reports”.',
          };
        } catch (error) {
          console.error(error);
          driveReportStatus = {
            tone: 'error',
            text: `Could not save to Google Drive: ${
              error instanceof Error ? error.message : 'please try again.'
            } Download the PDF below instead.`,
          };
        }
      }

      reportDetails.textContent = `${filename} was generated. Download it below.`;
      reportDownloadLink.href = reportPdfUrl;
      reportDownloadLink.download = filename;
      reportDriveStatus.hidden = true;
      reportDriveStatus.textContent = '';
      reportDriveStatus.removeAttribute('data-tone');
      if (driveReportStatus) {
        reportDriveStatus.hidden = false;
        reportDriveStatus.dataset.tone = driveReportStatus.tone;
        reportDriveStatus.textContent = driveReportStatus.text;
      }
      if (root.isConnected && !reportDialog.open) {
        if (!tutorialMode) hideDriveProgress();
        reportDialog.showModal();
        document.body.classList.add('modal-open');
      }
    } catch (error) {
      console.error(error);
      showGenerateError(
        error instanceof Error ? error.message : 'Could not generate the PDF. Please try again.',
      );
    } finally {
      if (tutorialGenerating) tutorialGenerating.hidden = true;
      if (!tutorialMode) hideDriveProgress();
      if (generateBtn.isConnected) {
        generateBtn.disabled = false;
        generateBtn.classList.remove('is-busy');
        generateBtn.innerHTML = originalMarkup;
      }
    }
  };

  const submitEncryptionChoice = (): void => {
    clearEncryptionError();
    const existingPassword = ctx.data.settings.pdfPassword.trim();
    if (existingPassword !== '') {
      if (!tutorialMode) {
        const existingError = encryptionPasswordError(existingPassword);
        if (existingError) {
          showEncryptionError(existingError);
          return;
        }
      }
      closeEncryptionDialog();
      void generateReport(true);
      return;
    }
    if (!encryptionPasswordInput) {
      showEncryptionError('Set an encryption password in Backups & data to encrypt PDFs.');
      return;
    }
    const password = encryptionPasswordInput.value.slice(0, 256);
    if (password.trim() === '') {
      showEncryptionError('Enter an encryption password, or choose No encryption.', encryptionPasswordInput);
      return;
    }
    const passwordError = encryptionPasswordError(password);
    if (passwordError) {
      showEncryptionError(passwordError, encryptionPasswordInput);
      return;
    }
    void (async () => {
      const previous = ctx.data.settings.pdfPassword;
      ctx.data.settings.pdfPassword = password;
      encryptionSubmit.disabled = true;
      const saved = await ctx.save();
      encryptionSubmit.disabled = false;
      if (!saved) {
        ctx.data.settings.pdfPassword = previous;
        showEncryptionError(
          'Could not save the encryption password. Check device storage and try again.',
          encryptionPasswordInput,
        );
        return;
      }
      passwordSetDuringEncryption = true;
      closeEncryptionDialog();
      await generateReport(true);
      if (passwordSetDuringEncryption && root.isConnected) {
        passwordSetDuringEncryption = false;
        ctx.render();
      }
    })();
  };

  generateBtn.addEventListener('click', () => {
    if (generateBtn.disabled) return;

    if (issues.length > 0) {
      goToWeekly(issues[0].section);
      return;
    }

    if (setupIssues.length > 0) {
      if (!setupDialog.open) setupDialog.showModal();
      document.body.classList.add('modal-open');
      const focusTarget = setupDialog.querySelector<HTMLButtonElement>('#setup-open-settings');
      requestAnimationFrame(() => focusTarget?.focus());
      return;
    }

    openPdfEncryptionDialog();
  });

  root.querySelector<HTMLButtonElement>('#report-ready-close')?.addEventListener('click', closeReportDialog);
  reportDialog.addEventListener('click', (event) => {
    if (isDialogBackdropClick(reportDialog, event)) closeReportDialog();
  });
  reportDialog.addEventListener('cancel', (event) => {
    if (event.target !== reportDialog) return;
    event.preventDefault();
    closeReportDialog();
  });
  reportDialog.addEventListener('close', () => {
    document.body.classList.remove('modal-open');
  });

  root.querySelector<HTMLButtonElement>('#setup-dialog-close')?.addEventListener('click', () => {
    closeSetupDialog();
  });
  root.querySelector<HTMLButtonElement>('#setup-cancel')?.addEventListener('click', () => {
    closeSetupDialog();
  });
  root.querySelector<HTMLButtonElement>('#setup-open-settings')?.addEventListener('click', () => {
    closeSetupDialog();
    ctx.navigate('settings');
  });
  root.querySelector<HTMLButtonElement>('#setup-generate-anyway')?.addEventListener('click', () => {
    closeSetupDialog();
    openPdfEncryptionDialog();
  });
  setupDialog.addEventListener('click', (event) => {
    if (isDialogBackdropClick(setupDialog, event)) closeSetupDialog();
  });
  setupDialog.addEventListener('close', () => {
    document.body.classList.remove('modal-open');
  });

  encryptionClose.addEventListener('click', closeEncryptionDialog);
  encryptionNo.addEventListener('click', () => {
    closeEncryptionDialog();
    void generateReport(false);
  });
  encryptionForm.addEventListener('submit', (event) => {
    event.preventDefault();
    submitEncryptionChoice();
  });
  encryptionDialog.addEventListener('click', (event) => {
    if (isDialogBackdropClick(encryptionDialog, event)) closeEncryptionDialog();
  });
  encryptionDialog.addEventListener('cancel', (event) => {
    if (event.target !== encryptionDialog) return;
    event.preventDefault();
    closeEncryptionDialog();
  });
  encryptionDialog.addEventListener('close', () => {
    document.body.classList.remove('modal-open');
  });

  void hydrateRefundReceipts();
}

