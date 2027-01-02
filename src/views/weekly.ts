import type { AppContext } from '../app';
import { confirmAction } from '../confirm';
import {
  addDays,
  clampToCurrentWeek,
  currentWeekStart,
  isDateInWeek,
  isFutureWeek,
  isValidISODate,
  startOfWeek,
  todayISO,
  weekDates,
} from '../dates';
import { esc, guardDialogBackdrop, isDialogBackdropClick, parseNumberInput } from '../dom';
import { currencySymbol, formatDayMedium, formatMoney, formatWeekRange } from '../format';
import { icons } from '../icons';
import { makeId } from '../ids';
import {
  compareTakings,
  summarizeWeek,
  weekEffectiveTakings,
  type TakingsComparison,
} from '../metrics';
import {
  clampReportText,
  emptyWeeklyReport,
  isWeeklyReportEmpty,
  REPORT_TEXT_MAX_LENGTH,
  roundMoney,
} from '../store';
import { compressReceiptImage } from '../images';
import { deleteReceipts, getReceipt, putReceipt } from '../database';
import { isWeekEditable, showEditLockMessage } from '../edit-lock';
import {
  EXPIRED_ATTACHMENT_MESSAGE,
  isAttachmentExpired,
} from '../retention';
import type {
  G4sCollection,
  IncidenceItem,
  MaintenanceItem,
  ReceiptRecord,
  RequestItem,
  SicknessItem,
  StaffItem,
  WeeklyReport,
} from '../types';

const REPORT_FIELDS = ['reasons', 'highlights', 'roadworks', 'commentary'] as const;
type ReportTextField = (typeof REPORT_FIELDS)[number];

function isReportTextField(value: string | undefined): value is ReportTextField {
  return value !== undefined && (REPORT_FIELDS as readonly string[]).includes(value);
}

function reportCharCountLabel(length: number): string {
  return `${length} / ${REPORT_TEXT_MAX_LENGTH} characters`;
}

function reportTextareaHtml(
  id: string,
  field: ReportTextField,
  value: string,
  rows: number,
  placeholder: string,
): string {
  const countId = `${id}-count`;
  return `<textarea class="input report-textarea" id="${id}" rows="${rows}" maxlength="${REPORT_TEXT_MAX_LENGTH}" data-report-field="${field}" aria-describedby="${countId}" placeholder="${esc(placeholder)}">${esc(value)}</textarea>
    <p class="field-hint report-char-count" id="${countId}" data-report-count="${field}">${esc(reportCharCountLabel(value.length))}</p>`;
}

function resizeReportTextarea(textarea: HTMLTextAreaElement): void {
  if (!textarea.isConnected || textarea.offsetParent === null) return;
  textarea.style.height = 'auto';
  const border = textarea.offsetHeight - textarea.clientHeight;
  textarea.style.height = `${textarea.scrollHeight + border}px`;
}

function resizeReportTextareas(scope: ParentNode): void {
  scope.querySelectorAll<HTMLTextAreaElement>('textarea.report-textarea').forEach(resizeReportTextarea);
}

const NOTE_SECTIONS = [
  { id: 'reasons', title: 'Reasons for being up or down vs previous week', category: 'performance' },
  { id: 'highlights', title: 'Highlights from last week', category: 'performance' },
  {
    id: 'roadworks',
    title: 'Road works & other issues affecting performance',
    category: 'performance',
  },
  { id: 'sickness', title: 'Sickness', category: 'performance' },
  { id: 'incidences', title: 'Incidences', category: 'people' },
  { id: 'staff', title: 'Staff Updates', category: 'people' },
  { id: 'requests', title: 'Requests', category: 'people' },
  { id: 'maintenance', title: 'Outstanding maintenance', category: 'operations' },
  { id: 'notes', title: 'Notes', category: 'notes' },
] as const;

type NoteSectionId = (typeof NOTE_SECTIONS)[number]['id'];

function noteSectionStatus(
  id: NoteSectionId,
  report: WeeklyReport,
): { label: string; filled: boolean } {
  const textStatus = (value: string) => {
    const filled = value.trim() !== '';
    return { label: filled ? 'Filled' : 'Not filled', filled };
  };
  const listStatus = (count: number, singular: string, plural: string) => ({
    label: count > 0 ? `${count} ${count === 1 ? singular : plural}` : 'Not filled',
    filled: count > 0,
  });

  switch (id) {
    case 'reasons':
      return textStatus(report.reasons);
    case 'highlights':
      return textStatus(report.highlights);
    case 'roadworks':
      return textStatus(report.roadworks);
    case 'sickness': {
      if (report.sickness.length > 0) {
        return listStatus(report.sickness.length, 'entry', 'entries');
      }
      if (report.sicknessLegacy.trim() !== '') return { label: 'Earlier note', filled: true };
      return { label: 'Not filled', filled: false };
    }
    case 'incidences':
      return listStatus(report.incidences.length, 'entry', 'entries');
    case 'staff':
      return listStatus(report.staff.length, 'entry', 'entries');
    case 'requests':
      return listStatus(report.requests.length, 'entry', 'entries');
    case 'maintenance':
      return listStatus(report.maintenance.length, 'ticket', 'tickets');
    case 'notes':
      return textStatus(report.commentary);
  }
}

function comparisonHint(comp: TakingsComparison, currency: string): string {
  const lw = comp.lastWeek;
  if (lw.total === null || comp.current === null) return 'No previous-week takings to compare with yet.';
  if (lw.total === 0) return 'Previous week had no recorded takings.';
  if (lw.pct !== null) {
    const percent = `${Math.abs(lw.pct).toFixed(1)}%`;
    return `Takings are ${lw.pct >= 0 ? 'up' : 'down'} ${percent} compared with the previous week (${formatMoney(lw.total, currency)}).`;
  }
  return 'Compared with the previous week.';
}

export function bestDayHint(
  bestDay: { date: string; grossSales: number } | null,
  currency: string,
): string {
  if (!bestDay) return 'No daily takings recorded this week yet.';
  return `Best day: ${formatDayMedium(bestDay.date)} · ${formatMoney(bestDay.grossSales, currency)} takings`;
}

export function worstDaysHint(
  days: readonly { date: string; entry: { grossSales: number } | null }[],
  currency: string,
): string {
  const recorded = days
    .filter(
      (day): day is { date: string; entry: { grossSales: number } } => day.entry !== null,
    )
    .map((day) => ({ date: day.date, grossSales: day.entry.grossSales }))
    .sort((a, b) => a.grossSales - b.grossSales || a.date.localeCompare(b.date))
    .slice(0, 2);
  if (recorded.length === 0) return 'No daily takings recorded this week yet.';
  const summary = recorded
    .map((day) => `${formatDayMedium(day.date)} · ${formatMoney(day.grossSales, currency)}`)
    .join(' · ');
  return `Worst days: ${summary}`;
}

function entrySummaryHtml(
  kind: 'maintenance' | 'incidence' | 'staff' | 'request' | 'sickness',
  id: string,
  title: string,
  detail: string,
  editLabel: string,
  removeLabel: string,
  editable = true,
): string {
  const copy = `<span class="entry-summary-copy">
      <span class="entry-summary-title">${esc(title)}</span>
      <span class="entry-summary-detail">${esc(detail)}</span>
    </span>`;
  if (!editable) {
    return `<div class="entry-summary-row is-locked">
      <div class="entry-summary-main entry-summary-static">${copy}</div>
    </div>`;
  }
  return `<div class="entry-summary-row">
    <button type="button" class="entry-summary-main" data-edit-entry="${kind}" data-entry-id="${esc(id)}" aria-label="${esc(editLabel)}">
      ${copy}
      <span class="entry-summary-chev" aria-hidden="true">${icons.chevronRight}</span>
    </button>
    <button type="button" class="icon-btn danger entry-summary-delete" data-remove-entry="${kind}" data-entry-id="${esc(id)}" aria-label="${esc(removeLabel)}" title="${esc(removeLabel)}">${icons.trash}</button>
  </div>`;
}

function maintenanceHtml(items: MaintenanceItem[], editable = true): string {
  if (items.length === 0) {
    return `<p class="maintenance-empty">${editable ? 'No outstanding maintenance recorded. Use “Add maintenance” to log a ticket.' : 'No outstanding maintenance recorded.'}</p>`;
  }
  return items
    .map((item) => {
      const ticket = item.ticket.trim() || 'No ticket number';
      const details = item.details.trim() || 'No details';
      return entrySummaryHtml(
        'maintenance',
        item.id,
        ticket,
        details,
        `Edit maintenance ticket ${ticket}`,
        `Remove maintenance ticket ${ticket}`,
        editable,
      );
    })
    .join('');
}

function incidenceHtml(items: IncidenceItem[], editable = true): string {
  if (items.length === 0) {
    return `<p class="maintenance-empty">${editable ? 'No incidences recorded. Use “Add incidence” to log one against a day.' : 'No incidences recorded.'}</p>`;
  }
  return items
    .map((item) => {
      const dateLabel = formatDayMedium(item.date);
      const details = item.details.trim() || 'No details';
      return entrySummaryHtml(
        'incidence',
        item.id,
        dateLabel,
        details,
        `Edit incidence for ${dateLabel}`,
        `Remove incidence for ${dateLabel}`,
        editable,
      );
    })
    .join('');
}

function sicknessHtml(items: SicknessItem[], editable = true): string {
  if (items.length === 0) {
    return `<p class="maintenance-empty">${editable ? 'No sickness recorded. Use “Add sickness” to log absences and how the shift was covered.' : 'No sickness recorded.'}</p>`;
  }
  return items
    .map((item) => {
      const name = item.employeeName.trim() || 'Employee not recorded';
      const cover = item.coverDetails.trim();
      const dateLabel = formatDayMedium(item.date);
      return entrySummaryHtml(
        'sickness',
        item.id,
        name,
        cover ? `${dateLabel} · ${cover}` : dateLabel,
        `Edit sickness entry for ${name}`,
        `Remove sickness entry for ${name}`,
        editable,
      );
    })
    .join('');
}

function g4sTriggerHtml(
  collection: G4sCollection | null,
  currency: string,
  weekStart: string,
  today: string,
  editable: boolean,
): string {
  const symbolless = (value: number): string => formatMoney(value, currency);
  let status = 'Not recorded';
  let meta = editable
    ? 'Add the collection date, amount and courier receipt.'
    : 'No courier collection logged for this week.';
  let state = 'is-empty';
  let thumb = '';
  if (collection) {
    const hasAmount = collection.amount !== null;
    status = hasAmount ? symbolless(collection.amount as number) : 'Amount missing';
    const receiptExpired =
      collection.receiptId !== null &&
      isAttachmentExpired(collection.date || weekStart, today);
    const missing: string[] = [];
    if (!collection.date) missing.push('date missing');
    if (!hasAmount) missing.push('amount missing');
    if (!collection.receiptId) missing.push('receipt missing');
    if (missing.length > 0) {
      state = 'is-partial';
      meta = `Date: ${collection.date ? formatDayMedium(collection.date) : 'missing'} · Receipt: ${collection.receiptId ? 'attached' : 'missing'}.${editable ? ' Fix incomplete details.' : ''}`;
    } else if (receiptExpired) {
      state = 'is-recorded';
      meta = `${formatDayMedium(collection.date)} · Receipt deleted after 14 weeks.`;
      thumb = `<span class="g4s-trigger-thumb is-expired" title="${esc(EXPIRED_ATTACHMENT_MESSAGE)}"><span class="g4s-thumb-expired">14w+ deleted</span></span>`;
    } else {
      state = 'is-recorded';
      meta = `${formatDayMedium(collection.date)} · Courier receipt attached.`;
      thumb = `<span class="g4s-trigger-thumb" data-g4s-thumb="${esc(collection.receiptId ?? '')}"><span class="g4s-thumb-placeholder">Loading…</span></span>`;
    }
  }
  const icon = collection ? icons.check : icons.receipt;
  const body = `<span class="g4s-trigger-body">
      <span class="g4s-trigger-label">Courier cash collection</span>
      <span class="g4s-trigger-status"><span class="g4s-trigger-icon" aria-hidden="true">${icon}</span>${esc(status)}</span>
      <span class="g4s-trigger-meta">${esc(meta)}</span>
    </span>
    ${thumb}`;
  if (!editable) {
    return `<div class="g4s-trigger ${state} is-locked">${body}</div>`;
  }
  return `<button type="button" class="g4s-trigger ${state}" id="open-g4s-btn" aria-haspopup="dialog" aria-controls="g4s-dialog">
    ${body}
  </button>`;
}

function staffHtml(items: StaffItem[], editable = true): string {
  if (items.length === 0) {
    return `<p class="maintenance-empty">${editable ? 'No staff updates recorded. Use “Add staff update” to add one.' : 'No staff updates recorded.'}</p>`;
  }
  return items
    .map((item) => {
      const name = item.name.trim() || 'Staff update';
      const details = item.details.trim() || 'No notes';
      return entrySummaryHtml(
        'staff',
        item.id,
        name,
        details,
        `Edit staff update ${name}`,
        `Remove staff update ${name}`,
        editable,
      );
    })
    .join('');
}

function requestHtml(items: RequestItem[], editable = true): string {
  if (items.length === 0) {
    return `<p class="maintenance-empty">${editable ? 'No requests recorded. Use “Add request” to add one.' : 'No requests recorded.'}</p>`;
  }
  return items
    .map((item, index) => {
      const details = item.details.trim() || 'No details';
      return entrySummaryHtml(
        'request',
        item.id,
        `Request ${index + 1}`,
        details,
        `Edit request ${index + 1}`,
        `Remove request ${index + 1}`,
        editable,
      );
    })
    .join('');
}

export function renderWeekly(root: HTMLElement, ctx: AppContext): void {
  const { data, ui } = ctx;
  const settings = data.settings;
  const currency = settings.currency;
  const symbol = currencySymbol(currency);
  const today = todayISO();
  const storedWeekStart = isValidISODate(ui.weeklyWeekStart) ? ui.weeklyWeekStart : today;
  const weekStart = startOfWeek(
    clampToCurrentWeek(storedWeekStart, settings.weekStartsOn, today),
    settings.weekStartsOn,
  );
  ui.weeklyWeekStart = weekStart;
  const currentWeek = currentWeekStart(settings.weekStartsOn, today);

  const summary = summarizeWeek(data, weekStart);
  const comparison = compareTakings(data, weekStart);
  const savedReport: WeeklyReport = data.weeklyReports[weekStart] ?? emptyWeeklyReport();
  const weekDayDates = summary.days.map((day) => day.date);
  const hasEntries = summary.recordedDays > 0;
  const hasTakingsData = summary.totalTakings !== null;
  const weekLabel = formatWeekRange(weekStart);
  const isCurrentWeek = currentWeek === weekStart;
  const weekEditable = isWeekEditable(weekStart, today);
  const comparisonSentence = comparisonHint(comparison, currency);
  const bestDaySentence = bestDayHint(summary.bestDay, currency);
  const worstDaysSentence = worstDaysHint(summary.days, currency);
  const previousWeeksCount = comparison.last13Weeks.weeksCount;
  const previousWeekStarts = Array.from({ length: 12 }, (_, index) =>
    addDays(weekStart, -7 * (index + 1)),
  );
  const showPreviousWeeksAction = previousWeekStarts.some(
    (start) => weekEffectiveTakings(data, start) === null,
  );

  root.innerHTML = `
    <section class="page-head weekly-head">
      <div>
        <p class="eyebrow">Weekly wrap-up</p>
      </div>
    </section>

    <div class="week-toolbar" aria-label="Choose week">
      <div class="week-picker">
        <button type="button" class="icon-btn" id="prev-week" aria-label="Previous week" title="Previous week">${icons.chevronLeft}</button>
        <input type="date" id="week-date-input" value="${weekStart}" max="${addDays(currentWeek, 6)}" aria-label="Pick any day to show its week">
        <button type="button" class="icon-btn" id="next-week" aria-label="Next week" title="Next week" ${isCurrentWeek ? 'disabled' : ''}>${icons.chevronRight}</button>
      </div>
      <button type="button" class="btn ghost small" id="this-week" ${isCurrentWeek ? 'disabled' : ''}>This week</button>
      <div class="week-info">
        <span class="week-caption">Week of</span>
        <strong>${esc(weekLabel)}</strong>
      </div>
    </div>

    <div id="weekly-content"></div>
  `;

  const content = root.querySelector<HTMLDivElement>('#weekly-content')!;
  content.classList.toggle('is-locked-week', !weekEditable);
  const weekDateInput = root.querySelector<HTMLInputElement>('#week-date-input')!;
  const prevBtn = root.querySelector<HTMLButtonElement>('#prev-week')!;
  const nextBtn = root.querySelector<HTMLButtonElement>('#next-week')!;
  const thisWeekBtn = root.querySelector<HTMLButtonElement>('#this-week')!;

  const goToWeek = (start: string): void => {
    ui.weeklyWeekStart = startOfWeek(
      clampToCurrentWeek(start, settings.weekStartsOn),
      settings.weekStartsOn,
    );
    ctx.render();
  };
  const goToDaily = (): void => {
    ui.dailyDate = isDateInWeek(today, weekStart) ? today : weekStart;
    ctx.navigate('daily');
  };

  prevBtn.addEventListener('click', () => goToWeek(addDays(weekStart, -7)));
  nextBtn.addEventListener('click', () => {
    const next = addDays(weekStart, 7);
    if (isFutureWeek(next, settings.weekStartsOn)) return;
    goToWeek(next);
  });
  thisWeekBtn.addEventListener('click', () => {
    const current = startOfWeek(today, settings.weekStartsOn);
    if (current !== weekStart) goToWeek(current);
  });
  weekDateInput.addEventListener('change', () => {
    const picked = weekDateInput.value;
    if (!isValidISODate(picked)) return;
    if (isFutureWeek(picked, settings.weekStartsOn)) {
      weekDateInput.value = weekStart;
      return;
    }
    goToWeek(startOfWeek(picked, settings.weekStartsOn));
  });
  const currentReport = (): WeeklyReport =>
    ctx.data.weeklyReports[weekStart] ?? emptyWeeklyReport();

  const ensureReport = (): WeeklyReport => {
    let current = ctx.data.weeklyReports[weekStart];
    if (!current) {
      current = emptyWeeklyReport();
      ctx.data.weeklyReports[weekStart] = current;
    }
    return current;
  };

  const showG4sField = settings.g4sEnabled;
  const takingsCardHtml = `
    <section class="card takings-card" aria-label="Weekly takings">
      <div class="takings-grid${showG4sField ? ' with-g4s' : ''}">
        <div class="field">
          <label for="weekly-takings">Total weekly takings (gross)</label>
          <div class="money-input">
            <span aria-hidden="true">${esc(symbol)}</span>
            <input id="weekly-takings" type="number" inputmode="decimal" step="0.01" min="0" placeholder="${hasEntries ? esc(String(summary.totalGross)) : '0.00'}" value="${savedReport.weeklyTakings !== null ? esc(String(savedReport.weeklyTakings)) : ''}">
          </div>
          <p class="field-hint">Leave blank to use the sum of daily takings (${esc(formatMoney(summary.totalGross, currency))}).</p>
        </div>
        <div class="field">
          <label for="weekly-payroll">Total payroll cost <span class="label-note">optional</span></label>
          <div class="money-input">
            <span aria-hidden="true">${esc(symbol)}</span>
            <input id="weekly-payroll" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" value="${savedReport.totalPayrollCost !== null ? esc(String(savedReport.totalPayrollCost)) : ''}">
          </div>
          <p class="field-hint">Payroll labour cost.</p>
        </div>
        ${
          showG4sField
            ? `<div class="field g4s-field">
                 <span class="field-label">Courier cash collection</span>
                 <div id="g4s-trigger-wrap">${g4sTriggerHtml(savedReport.g4sCollection, currency, weekStart, today, weekEditable)}</div>
               </div>`
            : ''
        }
      </div>
      ${
        showPreviousWeeksAction
          ? `<div class="previous-weeks-action">
               <button type="button" class="btn ghost" id="open-previous-weeks-btn">${icons.calendar}<span>Add previous week totals</span></button>
               <p class="field-hint">${previousWeeksCount} of 13 weeks recorded for this week’s averages.</p>
             </div>`
          : ''
      }
    </section>
  `;

  const previousWeekRowsHtml = previousWeekStarts
    .map((start) => {
      const report = ctx.data.weeklyReports[start];
      const logged = report?.weeklyTakings ?? null;
      const hasDaily = weekDates(start).some((date) => Boolean(ctx.data.entries[date]));
      const effective = weekEffectiveTakings(ctx.data, start);
      const status =
        logged !== null
          ? hasDaily
            ? 'Weekly total saved · overrides daily summaries'
            : 'Total only'
          : effective !== null
            ? `Using daily summaries · ${formatMoney(effective, currency)}`
            : 'No total recorded';
      return `<div class="previous-week-row">
        <label class="previous-week-label" for="previous-week-${start}">
          <span class="previous-week-title">${esc(formatWeekRange(start))}</span>
          <span class="previous-week-status">${esc(status)}</span>
        </label>
        <div class="money-input previous-week-input">
          <span aria-hidden="true">${esc(symbol)}</span>
          <input id="previous-week-${start}" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" value="${logged !== null ? esc(String(logged)) : ''}" data-previous-week-input="${start}" aria-label="Total weekly takings for ${esc(formatWeekRange(start))}">
        </div>
      </div>`;
    })
    .join('');

  const sectionBodyHtml = (id: NoteSectionId): string => {
    switch (id) {
      case 'reasons':
        return `<div class="field">
            <label class="sr-only" for="weekly-reasons">Reasons for being up or down vs previous week</label>
            ${reportTextareaHtml('weekly-reasons', 'reasons', savedReport.reasons, 3, 'What drove the change? Promotions, events, weather, stock, staffing…')}
            <p class="field-hint" data-comparison-hint>${esc(comparisonSentence)}</p>
          </div>`;
      case 'highlights':
        return `<div class="field">
            <label class="sr-only" for="weekly-highlights">Highlights from last week</label>
            ${reportTextareaHtml('weekly-highlights', 'highlights', savedReport.highlights, 3, 'Wins, standout products, events, customer feedback…')}
            <p class="field-hint" data-best-day-hint>${esc(bestDaySentence)}</p>
          </div>`;
      case 'roadworks':
        return `<div class="field">
            <label class="sr-only" for="weekly-roadworks">Road works &amp; other issues affecting performance</label>
            ${reportTextareaHtml('weekly-roadworks', 'roadworks', savedReport.roadworks, 3, 'Road closures, weather, supply problems, competitors…')}
            <p class="field-hint" data-worst-days-hint>${esc(worstDaysSentence)}</p>
          </div>`;
      case 'sickness':
        return `<div class="note-section-toolbar">
            <p class="hint">Log each sickness absence against the day it happened, with how the shift was covered.</p>
            ${weekEditable ? `<button type="button" class="btn ghost small" id="add-sickness-btn">${icons.plus}<span>Add sickness</span></button>` : ''}
          </div>
          <div id="sickness-list" class="sickness-list">${sicknessHtml(savedReport.sickness, weekEditable)}</div>
          ${
            savedReport.sicknessLegacy.trim() !== ''
              ? `<div class="legacy-note">
                   <p class="legacy-note-label">Earlier note</p>
                   <p class="legacy-note-text">${esc(savedReport.sicknessLegacy)}</p>
                 </div>`
              : ''
          }`;
      case 'incidences':
        return `<div class="note-section-toolbar">
            <p class="hint">Log each incidence against the day it happened — include the details.</p>
            ${weekEditable ? `<button type="button" class="btn ghost small" id="add-incidence-btn">${icons.plus}<span>Add incidence</span></button>` : ''}
          </div>
          <div id="incidence-list" class="incidence-list">${incidenceHtml(savedReport.incidences, weekEditable)}</div>`;
      case 'staff':
        return `<div class="note-section-toolbar">
            <p class="hint">Add a separate entry for each staff member or scheduling update.</p>
            ${weekEditable ? `<button type="button" class="btn ghost small" id="add-staff-btn">${icons.plus}<span>Add staff update</span></button>` : ''}
          </div>
          <div id="staff-list" class="staff-list">${staffHtml(savedReport.staff, weekEditable)}</div>`;
      case 'requests':
        return `<div class="note-section-toolbar">
            <p class="hint">Requests to your line manager — add one entry per request.</p>
            ${weekEditable ? `<button type="button" class="btn ghost small" id="add-request-btn">${icons.plus}<span>Add request</span></button>` : ''}
          </div>
          <div id="request-list" class="request-list">${requestHtml(savedReport.requests, weekEditable)}</div>`;
      case 'maintenance':
        return `<div class="note-section-toolbar">
            <p class="hint">Each maintenance entry needs both a ticket number and details.</p>
            ${weekEditable ? `<button type="button" class="btn ghost small" id="add-maintenance-btn">${icons.plus}<span>Add maintenance</span></button>` : ''}
          </div>
          <div id="maintenance-list" class="maintenance-list">${maintenanceHtml(savedReport.maintenance, weekEditable)}</div>`;
      case 'notes':
        return `<div class="field">
            <label class="sr-only" for="weekly-notes">Notes <span class="label-note">optional</span></label>
            ${reportTextareaHtml('weekly-notes', 'commentary', savedReport.commentary, 4, 'Anything else worth noting…')}
          </div>`;
    }
  };

  const sectionStatuses = new Map<NoteSectionId, { label: string; filled: boolean }>();
  for (const meta of NOTE_SECTIONS) {
    sectionStatuses.set(meta.id, noteSectionStatus(meta.id, savedReport));
  }

  const sectionsHtml = NOTE_SECTIONS.map((meta) => {
    const status = sectionStatuses.get(meta.id)!;
    return `<section class="card note-section" data-note-section="${meta.id}" data-note-category="${meta.category}">
      <button type="button" class="note-section-toggle" data-section-toggle="${meta.id}" aria-expanded="false" aria-controls="note-body-${meta.id}">
        <span class="note-section-title">${esc(meta.title)}</span>
        <span class="note-section-meta">
          <span class="note-section-status${status.filled ? ' is-filled' : ''}">${esc(status.label)}</span>
          <span class="note-section-chevron" aria-hidden="true">${weekEditable ? icons.chevronDown : icons.lock}</span>
        </span>
      </button>
      <div class="note-section-body" id="note-body-${meta.id}" hidden>
        ${sectionBodyHtml(meta.id)}
      </div>
    </section>`;
  }).join('');

  const emptyWeekNotice =
    !hasEntries && !hasTakingsData && !savedReport.incomplete
      ? `<section class="card empty-card compact-empty">
           <div class="empty-icon" aria-hidden="true">${icons.calendar}</div>
           <h2>No summaries for this week yet</h2>
           <p>Log daily takings, orders, cash reconciliation and refunds for ${esc(weekLabel)} to build the weekly dashboard.${weekEditable ? ' You can still write the report sections below, or enter a total-only week above.' : ''}</p>
           <div class="empty-actions">
             ${weekEditable ? `<button type="button" class="btn primary" id="add-day-btn">${icons.plus}<span>Add a daily summary</span></button>` : ''}
             ${
               comparison.lastWeek.total !== null
                 ? `<button type="button" class="btn ghost" id="prev-data-btn">${icons.chevronLeft}<span>View previous week</span></button>`
                 : ''
             }
           </div>
         </section>`
      : '';

  content.innerHTML = `
    ${takingsCardHtml}
    ${emptyWeekNotice}
    <section class="card notes-workspace" aria-label="Weekly report sections">
      <div class="card-head">
        <div>
          <h2>Report sections</h2>
        </div>
      </div>

      <div class="note-sections">${sectionsHtml}</div>
    </section>

    <div class="weekly-actions">
      <button type="button" class="btn primary" id="open-preview-btn">${icons.eye}<span>Preview report</span></button>
    </div>

    <dialog id="previous-weeks-dialog" class="section-modal previous-weeks-dialog" aria-labelledby="previous-weeks-title">
      <form id="previous-weeks-form" class="previous-weeks-form" novalidate>
        <div class="section-modal-head">
          <div class="section-modal-heading">
            <p class="section-modal-eyebrow">Weekly comparisons</p>
            <h2 id="previous-weeks-title">Add previous week totals</h2>
          </div>
          <div class="section-modal-head-actions">
            <button type="button" class="icon-btn" id="previous-weeks-close" aria-label="Close previous week totals" title="Close">${icons.x}</button>
          </div>
        </div>
        <div class="section-modal-body previous-weeks-body">
          <p class="field-hint previous-weeks-intro">Enter total weekly takings for earlier weeks. Blank weeks with daily summaries keep using their daily totals.</p>
          <div class="previous-weeks-list">${previousWeekRowsHtml}</div>
          <p class="form-error" id="previous-weeks-error" role="alert" hidden></p>
        </div>
        <div class="section-modal-foot previous-weeks-foot">
          <span class="g4s-foot-spacer"></span>
          <button type="submit" class="btn primary" id="previous-weeks-save">Save previous weeks</button>
        </div>
      </form>
    </dialog>

    <dialog id="section-modal" class="section-modal" aria-labelledby="section-modal-title">
      <div class="section-modal-head">
        <div class="section-modal-heading">
          <p class="section-modal-eyebrow">Report section</p>
          <h2 id="section-modal-title"></h2>
        </div>
        <div class="section-modal-head-actions">
          <span class="note-section-status" id="section-modal-status"></span>
          <button type="button" class="icon-btn" id="section-modal-close" aria-label="Close section" title="Close">${icons.x}</button>
        </div>
      </div>
      <div class="section-modal-body" id="section-modal-body"></div>
      <div class="section-modal-foot">
        <button type="button" class="btn ghost small" id="section-modal-prev">${icons.chevronLeft}<span>Previous</span></button>
        <button type="button" class="btn ghost small" id="section-modal-next"><span>Next</span>${icons.chevronRight}</button>
        <button type="button" class="btn primary" id="section-modal-done">Done</button>
      </div>
    </dialog>

    <dialog id="g4s-dialog" class="section-modal g4s-dialog" aria-labelledby="g4s-dialog-title">
      <form id="g4s-form" class="g4s-form" novalidate>
        <div class="section-modal-head">
          <div class="section-modal-heading">
            <p class="section-modal-eyebrow">Weekly collection</p>
            <h2 id="g4s-dialog-title">Courier cash collection</h2>
          </div>
          <div class="section-modal-head-actions">
            <button type="button" class="icon-btn" id="g4s-close" aria-label="Close courier cash collection" title="Close">${icons.x}</button>
          </div>
        </div>
        <div class="section-modal-body g4s-body">
          <div class="field">
            <label for="g4s-date">Collection date</label>
            <select class="input" id="g4s-date">
              ${weekDayDates.map((date) => `<option value="${date}">${esc(formatDayMedium(date))}</option>`).join('')}
            </select>
            <p class="field-hint">Choose a day in ${esc(weekLabel)}.</p>
          </div>
          <div class="field">
            <label for="g4s-amount">Total amount collected</label>
            <div class="money-input">
              <span aria-hidden="true">${esc(symbol)}</span>
              <input id="g4s-amount" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00">
            </div>
          </div>
          <div class="field">
            <span class="field-label">Courier receipt photo</span>
            <div class="attachment-box">
              <div id="g4s-receipt-preview" class="attachment-thumbs" hidden></div>
              <div class="attachment-actions">
                <label class="btn ghost small receipt-pick">
                  ${icons.receipt}<span id="g4s-receipt-label">Add receipt photo</span>
                  <input type="file" id="g4s-receipt-file" accept="image/*" class="sr-only" aria-label="Upload courier receipt photo">
                </label>
                <button type="button" class="btn ghost small" id="g4s-receipt-remove" hidden>Remove photo</button>
                <span class="attachment-hint">A photo or scan of the courier receipt</span>
              </div>
            </div>
          </div>
          <p class="form-error" id="g4s-error" role="alert" hidden></p>
        </div>
        <div class="section-modal-foot g4s-foot">
          <button type="button" class="btn ghost g4s-remove-btn" id="g4s-remove" hidden>${icons.trash}<span>Remove collection</span></button>
          <span class="g4s-foot-spacer"></span>
          <button type="submit" class="btn primary" id="g4s-save">Save collection</button>
        </div>
      </form>
    </dialog>

    <dialog id="entry-dialog" class="section-modal entry-dialog" aria-labelledby="entry-dialog-title">
      <form id="entry-form" class="entry-form" novalidate autocomplete="off">
        <div class="section-modal-head">
          <div class="section-modal-heading">
            <p class="section-modal-eyebrow" id="entry-dialog-eyebrow">Report section</p>
            <h2 id="entry-dialog-title"></h2>
          </div>
          <div class="section-modal-head-actions">
            <button type="button" class="icon-btn" id="entry-dialog-close" aria-label="Close entry" title="Close">${icons.x}</button>
          </div>
        </div>
        <div class="section-modal-body entry-dialog-body" id="entry-dialog-body"></div>
        <div class="section-modal-foot entry-dialog-foot">
          <button type="button" class="btn ghost" id="entry-cancel">Cancel</button>
          <button type="submit" class="btn primary" id="entry-save">Save</button>
        </div>
      </form>
    </dialog>
  `;

  content.querySelector<HTMLButtonElement>('#open-preview-btn')?.addEventListener('click', () => {
    ctx.navigate('preview');
  });
  content.querySelector<HTMLButtonElement>('#add-day-btn')?.addEventListener('click', () => {
    if (!weekEditable) {
      showEditLockMessage();
      return;
    }
    goToDaily();
  });
  content.querySelector<HTMLButtonElement>('#prev-data-btn')?.addEventListener('click', () => {
    goToWeek(addDays(weekStart, -7));
  });

  const takingsInput = content.querySelector<HTMLInputElement>('#weekly-takings');
  const payrollInput = content.querySelector<HTMLInputElement>('#weekly-payroll');
  if (!weekEditable) {
    content.querySelectorAll<HTMLTextAreaElement>('.report-textarea').forEach((textarea) => {
      textarea.readOnly = true;
    });
    for (const input of [takingsInput, payrollInput]) {
      if (!input) continue;
      input.readOnly = true;
      input.addEventListener('click', showEditLockMessage);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Tab') return;
        event.preventDefault();
        showEditLockMessage();
      });
    }
  }
  const refreshComparisonHint = (): void => {
    const hint = content.querySelector<HTMLElement>('[data-comparison-hint]');
    if (hint) hint.textContent = comparisonHint(compareTakings(ctx.data, weekStart), currency);
  };

  takingsInput?.addEventListener('input', () => {
    if (!weekEditable) {
      showEditLockMessage();
      return;
    }
    const report = ensureReport();
    const value = parseNumberInput(takingsInput.value);
    report.weeklyTakings = value === null || value < 0 ? null : value;
    void ctx.save().then((ok) => {
      if (ok) refreshComparisonHint();
    });
  });
  payrollInput?.addEventListener('input', () => {
    if (!weekEditable) {
      showEditLockMessage();
      return;
    }
    const report = ensureReport();
    const value = parseNumberInput(payrollInput.value);
    report.totalPayrollCost = value === null || value < 0 ? null : roundMoney(value);
    void ctx.save();
  });

  const maintenanceList = content.querySelector<HTMLDivElement>('#maintenance-list')!;
  const addMaintenanceBtn = content.querySelector<HTMLButtonElement>('#add-maintenance-btn');
  const incidenceList = content.querySelector<HTMLDivElement>('#incidence-list')!;
  const addIncidenceBtn = content.querySelector<HTMLButtonElement>('#add-incidence-btn');
  const staffList = content.querySelector<HTMLDivElement>('#staff-list')!;
  const addStaffBtn = content.querySelector<HTMLButtonElement>('#add-staff-btn');
  const requestList = content.querySelector<HTMLDivElement>('#request-list')!;
  const addRequestBtn = content.querySelector<HTMLButtonElement>('#add-request-btn');
  const sicknessList = content.querySelector<HTMLDivElement>('#sickness-list')!;
  const addSicknessBtn = content.querySelector<HTMLButtonElement>('#add-sickness-btn');

  const sectionModal = content.querySelector<HTMLDialogElement>('#section-modal')!;
  sectionModal.classList.toggle('is-locked-modal', !weekEditable);
  const sectionModalTitle = content.querySelector<HTMLElement>('#section-modal-title')!;
  const sectionModalStatus = content.querySelector<HTMLSpanElement>('#section-modal-status')!;
  const sectionModalBody = content.querySelector<HTMLDivElement>('#section-modal-body')!;
  const sectionModalPrev = content.querySelector<HTMLButtonElement>('#section-modal-prev')!;
  const sectionModalNext = content.querySelector<HTMLButtonElement>('#section-modal-next')!;
  const entryDialog = content.querySelector<HTMLDialogElement>('#entry-dialog')!;
  const entryDialogTitle = content.querySelector<HTMLElement>('#entry-dialog-title')!;
  const entryDialogEyebrow = content.querySelector<HTMLElement>('#entry-dialog-eyebrow')!;
  const entryDialogBody = content.querySelector<HTMLDivElement>('#entry-dialog-body')!;
  const noteSections = [...content.querySelectorAll<HTMLElement>('.note-section')];
  guardDialogBackdrop(sectionModal);
  guardDialogBackdrop(entryDialog);
  let activeSection: HTMLElement | null = null;
  let activeBody: HTMLElement | null = null;

  const persist = (): void => {
    void ctx.save();
  };

  const refreshSectionStatus = (sectionId: NoteSectionId): void => {
    const section = content.querySelector<HTMLElement>(`[data-note-section="${sectionId}"]`);
    if (!section) return;
    const status = noteSectionStatus(sectionId, currentReport());
    const badge = section.querySelector<HTMLSpanElement>('.note-section-status');
    if (badge) {
      badge.textContent = status.label;
      badge.classList.toggle('is-filled', status.filled);
    }
    if (activeSection?.dataset.noteSection === sectionId) {
      sectionModalStatus.textContent = status.label;
      sectionModalStatus.classList.toggle('is-filled', status.filled);
    }
  };

  const renderMaintenance = (items: MaintenanceItem[]): void => {
    maintenanceList.innerHTML = maintenanceHtml(items, weekEditable);
    refreshSectionStatus('maintenance');
  };
  const renderIncidences = (items: IncidenceItem[]): void => {
    incidenceList.innerHTML = incidenceHtml(items, weekEditable);
    refreshSectionStatus('incidences');
  };
  const renderStaff = (items: StaffItem[]): void => {
    staffList.innerHTML = staffHtml(items, weekEditable);
    refreshSectionStatus('staff');
  };
  const renderRequests = (items: RequestItem[]): void => {
    requestList.innerHTML = requestHtml(items, weekEditable);
    refreshSectionStatus('requests');
  };
  const renderSickness = (items: SicknessItem[]): void => {
    sicknessList.innerHTML = sicknessHtml(items, weekEditable);
    refreshSectionStatus('sickness');
  };

  const visibleSections = (): HTMLElement[] => noteSections.filter((section) => !section.hidden);

  const restoreActiveSection = (): void => {
    if (!activeSection || !activeBody) return;
    activeSection.appendChild(activeBody);
    activeBody.hidden = true;
    activeSection.classList.remove('is-open');
    activeSection
      .querySelector<HTMLButtonElement>('.note-section-toggle')
      ?.setAttribute('aria-expanded', 'false');
    activeSection = null;
    activeBody = null;
  };

  const loadSectionIntoModal = (section: HTMLElement): void => {
    if (activeSection === section) return;
    restoreActiveSection();
    const body = section.querySelector<HTMLElement>('.note-section-body');
    if (!body) return;
    activeSection = section;
    activeBody = body;
    body.hidden = false;
    sectionModalBody.replaceChildren(body);
    section.classList.add('is-open');
    section
      .querySelector<HTMLButtonElement>('.note-section-toggle')
      ?.setAttribute('aria-expanded', 'true');
    sectionModalTitle.textContent =
      section.querySelector('.note-section-title')?.textContent ?? 'Report section';
    const status = noteSectionStatus(section.dataset.noteSection as NoteSectionId, currentReport());
    sectionModalStatus.textContent = status.label;
    sectionModalStatus.classList.toggle('is-filled', status.filled);
    const visible = visibleSections();
    sectionModalPrev.disabled = visible[0] === section;
    sectionModalNext.disabled = visible[visible.length - 1] === section;
  };

  const openSectionModal = (section: HTMLElement): void => {
    if (!weekEditable) {
      showEditLockMessage();
      return;
    }
    loadSectionIntoModal(section);
    if (!sectionModal.open) {
      sectionModal.showModal();
      document.body.classList.add('modal-open');
    }
    resizeReportTextareas(sectionModalBody);
    requestAnimationFrame(() => {
      resizeReportTextareas(sectionModalBody);
      const focusTarget = sectionModalBody.querySelector<HTMLElement>(
        'textarea, input, select, button',
      );
      (focusTarget ?? sectionModal.querySelector<HTMLButtonElement>('#section-modal-done'))?.focus();
    });
  };

  sectionModal.addEventListener('close', () => {
    if (entryDialog.open) {
      entryDialogState = null;
      entryDialog.close();
    }
    restoreActiveSection();
    document.body.classList.remove('modal-open');
  });
  sectionModal.addEventListener('cancel', (event) => {
    event.preventDefault();
    sectionModal.close();
  });
  sectionModal.addEventListener('click', (event) => {
    if (isDialogBackdropClick(sectionModal, event)) sectionModal.close();
  });
  content.querySelector<HTMLButtonElement>('#section-modal-close')?.addEventListener('click', () => {
    sectionModal.close();
  });
  content.querySelector<HTMLButtonElement>('#section-modal-done')?.addEventListener('click', () => {
    sectionModal.close();
  });
  sectionModalPrev.addEventListener('click', () => {
    if (!activeSection) return;
    const visible = visibleSections();
    const index = visible.indexOf(activeSection) - 1;
    if (index >= 0) openSectionModal(visible[index]);
  });
  sectionModalNext.addEventListener('click', () => {
    if (!activeSection) return;
    const visible = visibleSections();
    const index = visible.indexOf(activeSection) + 1;
    if (index < visible.length) openSectionModal(visible[index]);
  });

  content.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const toggle = target.closest<HTMLButtonElement>('[data-section-toggle]');
    if (toggle) {
      const section = toggle.closest<HTMLElement>('.note-section');
      if (section) openSectionModal(section);
    }
  });

  content.addEventListener('input', (event) => {
    const target = event.target as HTMLInputElement | HTMLTextAreaElement;
    const reportField = target.dataset.reportField;
    if (!isReportTextField(reportField)) return;
    if (!weekEditable) {
      showEditLockMessage();
      return;
    }
    const textarea = target as HTMLTextAreaElement;
    const value = clampReportText(textarea.value);
    if (textarea.value !== value) textarea.value = value;
    const report = ensureReport();
    report[reportField] = value;
    content.querySelectorAll<HTMLElement>(`[data-report-count="${reportField}"]`).forEach((el) => {
      el.textContent = reportCharCountLabel(value.length);
    });
    resizeReportTextarea(textarea);
    refreshSectionStatus(reportField === 'commentary' ? 'notes' : reportField);
    persist();
  });

  const onWindowResize = (): void => {
    if (!content.isConnected) {
      window.removeEventListener('resize', onWindowResize);
      return;
    }
    resizeReportTextareas(content);
  };
  window.addEventListener('resize', onWindowResize);

  // ---------------------------------------------------------------------------
  // Add/edit overlays for list sections (maintenance, incidences, staff, requests, sickness)
  // ---------------------------------------------------------------------------

  type EntryKind = 'maintenance' | 'incidence' | 'staff' | 'request' | 'sickness';
  interface EntryDialogState {
    kind: EntryKind;
    id: string | null;
    opener: HTMLElement | null;
  }
  const ENTRY_META: Record<
    EntryKind,
    { eyebrow: string; addTitle: string; editTitle: string; removeQuestion: string }
  > = {
    maintenance: {
      eyebrow: 'Outstanding maintenance',
      addTitle: 'Add maintenance',
      editTitle: 'Edit maintenance',
      removeQuestion: 'Remove this maintenance entry?',
    },
    incidence: {
      eyebrow: 'Incidences',
      addTitle: 'Add incidence',
      editTitle: 'Edit incidence',
      removeQuestion: 'Remove this incidence entry?',
    },
    staff: {
      eyebrow: 'Staff Updates',
      addTitle: 'Add staff update',
      editTitle: 'Edit staff update',
      removeQuestion: 'Remove this staff update?',
    },
    request: {
      eyebrow: 'Requests',
      addTitle: 'Add request',
      editTitle: 'Edit request',
      removeQuestion: 'Remove this request?',
    },
    sickness: {
      eyebrow: 'Sickness',
      addTitle: 'Add sickness',
      editTitle: 'Edit sickness',
      removeQuestion: 'Remove this sickness entry?',
    },
  };
  const defaultEntryDate = isDateInWeek(today, weekStart) ? today : weekStart;
  let entryDialogState: EntryDialogState | null = null;

  const dateSelectOptions = (selected: string): string =>
    weekDayDates
      .map(
        (date) =>
          `<option value="${date}"${date === selected ? ' selected' : ''}>${esc(formatDayMedium(date))}</option>`,
      )
      .join('');

  const renderEntryFields = (kind: EntryKind, id: string | null): void => {
    const report = currentReport();
    let fields = '';
    if (kind === 'maintenance') {
      const item = id ? report.maintenance.find((entry) => entry.id === id) : undefined;
      fields = `<div class="form-stack">
        <div class="field">
          <label for="entry-ticket">Ticket number</label>
          <input class="input" id="entry-ticket" type="text" maxlength="120" placeholder="e.g. FM-2041" value="${esc(item?.ticket ?? '')}" autocomplete="off">
        </div>
        <div class="field">
          <label for="entry-details">Details</label>
          <textarea class="input" id="entry-details" rows="4" maxlength="2000" placeholder="What needs fixing, where, and any update…">${esc(item?.details ?? '')}</textarea>
        </div>
      </div>`;
    } else if (kind === 'incidence') {
      const item = id ? report.incidences.find((entry) => entry.id === id) : undefined;
      const selectedDate = item?.date ?? defaultEntryDate;
      fields = `<div class="form-stack">
        <div class="field">
          <label for="entry-date">Day</label>
          <select class="input" id="entry-date">${dateSelectOptions(selectedDate)}</select>
        </div>
        <div class="field">
          <label for="entry-details">Details</label>
          <textarea class="input" id="entry-details" rows="4" maxlength="2000" placeholder="What happened, where, and any action taken…">${esc(item?.details ?? '')}</textarea>
        </div>
      </div>`;
    } else if (kind === 'staff') {
      const item = id ? report.staff.find((entry) => entry.id === id) : undefined;
      fields = `<div class="form-stack">
        <div class="field">
          <label for="entry-name">Staff member / role <span class="label-note">optional</span></label>
          <input class="input" id="entry-name" type="text" maxlength="120" placeholder="e.g. Maya — bookseller" value="${esc(item?.name ?? '')}" autocomplete="off">
        </div>
        <div class="field">
          <label for="entry-details">Performance &amp; scheduling notes</label>
          <textarea class="input" id="entry-details" rows="4" maxlength="2000" placeholder="Performance, scheduling, hours and cover…">${esc(item?.details ?? '')}</textarea>
        </div>
      </div>`;
    } else if (kind === 'request') {
      const item = id ? report.requests.find((entry) => entry.id === id) : undefined;
      fields = `<div class="form-stack">
        <div class="field">
          <label for="entry-details">Request</label>
          <textarea class="input" id="entry-details" rows="4" maxlength="2000" placeholder="Any direct request made to your line manager…">${esc(item?.details ?? '')}</textarea>
        </div>
      </div>`;
    } else {
      const item = id ? report.sickness.find((entry) => entry.id === id) : undefined;
      const selectedDate = item?.date ?? defaultEntryDate;
      fields = `<div class="form-stack">
        <div class="field">
          <label for="entry-date">Day</label>
          <select class="input" id="entry-date">${dateSelectOptions(selectedDate)}</select>
        </div>
        <div class="field">
          <label for="entry-employee">Employee name</label>
          <input class="input" id="entry-employee" type="text" maxlength="120" placeholder="Who was off sick?" value="${esc(item?.employeeName ?? '')}" autocomplete="off">
        </div>
        <div class="field">
          <label for="entry-details">Notes</label>
          <textarea class="input" id="entry-details" rows="4" maxlength="2000" placeholder="Cover arranged, shift swapped, shift not covered…">${esc(item?.coverDetails ?? '')}</textarea>
        </div>
      </div>`;
    }
    entryDialogBody.innerHTML = `${fields}<p class="form-error" id="entry-error" role="alert" hidden></p>`;
  };

  const fieldValue = (selector: string): string =>
    entryDialogBody.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(selector)
      ?.value ?? '';

  const clearEntryError = (): void => {
    const errorEl = entryDialogBody.querySelector<HTMLParagraphElement>('#entry-error');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    entryDialogBody.querySelectorAll('.has-error').forEach((el) => el.classList.remove('has-error'));
    entryDialogBody
      .querySelectorAll('[aria-invalid="true"]')
      .forEach((el) => el.removeAttribute('aria-invalid'));
  };

  const showEntryError = (message: string, selector: string): void => {
    clearEntryError();
    const errorEl = entryDialogBody.querySelector<HTMLParagraphElement>('#entry-error');
    if (errorEl) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    }
    const field = entryDialogBody.querySelector<HTMLElement>(selector);
    if (!field) return;
    field.setAttribute('aria-invalid', 'true');
    field.closest('.field')?.classList.add('has-error');
    field.focus();
  };

  const openEntryDialog = (kind: EntryKind, id: string | null, opener: HTMLElement | null): void => {
    if (!weekEditable) {
      showEditLockMessage();
      return;
    }
    entryDialogState = { kind, id, opener };
    const meta = ENTRY_META[kind];
    entryDialogEyebrow.textContent = meta.eyebrow;
    entryDialogTitle.textContent = id ? meta.editTitle : meta.addTitle;
    renderEntryFields(kind, id);
    if (!entryDialog.open) entryDialog.showModal();
    requestAnimationFrame(() => {
      entryDialogBody.querySelector<HTMLElement>('input, textarea, select')?.focus();
    });
  };

  const cancelEntryDialog = (): void => {
    const state = entryDialogState;
    entryDialogState = null;
    clearEntryError();
    if (entryDialog.open) entryDialog.close();
    document.body.classList.toggle('modal-open', sectionModal.open);
    if (state?.opener && state.opener.isConnected) state.opener.focus();
  };

  const saveEntryDialog = (): void => {
    if (!weekEditable) {
      showEditLockMessage();
      return;
    }
    const state = entryDialogState;
    if (!state) return;
    clearEntryError();
    const report = ensureReport();
    let savedId = state.id ?? '';

    if (state.kind === 'maintenance') {
      const ticket = fieldValue('#entry-ticket').trim().slice(0, 120);
      const details = fieldValue('#entry-details').trim().slice(0, 2000);
      if (ticket === '') return showEntryError('Enter a ticket number.', '#entry-ticket');
      if (details === '') return showEntryError('Enter details for this maintenance ticket.', '#entry-details');
      const existing = state.id ? report.maintenance.find((entry) => entry.id === state.id) : undefined;
      if (existing) {
        existing.ticket = ticket;
        existing.details = details;
        savedId = existing.id;
      } else {
        savedId = makeId('maint');
        report.maintenance.push({ id: savedId, ticket, details });
      }
      renderMaintenance(report.maintenance);
    } else if (state.kind === 'incidence') {
      const date = fieldValue('#entry-date');
      const details = fieldValue('#entry-details').trim().slice(0, 2000);
      if (!weekDayDates.includes(date)) return showEntryError('Pick a day within this week.', '#entry-date');
      if (details === '') return showEntryError('Enter details for this incidence.', '#entry-details');
      const existing = state.id ? report.incidences.find((entry) => entry.id === state.id) : undefined;
      if (existing) {
        existing.date = date;
        existing.details = details;
        savedId = existing.id;
      } else {
        savedId = makeId('inc');
        report.incidences.push({ id: savedId, date, details });
      }
      renderIncidences(report.incidences);
    } else if (state.kind === 'staff') {
      const name = fieldValue('#entry-name').trim().slice(0, 120);
      const details = fieldValue('#entry-details').trim().slice(0, 2000);
      if (details === '') return showEntryError('Enter performance or scheduling notes for this staff update.', '#entry-details');
      const existing = state.id ? report.staff.find((entry) => entry.id === state.id) : undefined;
      if (existing) {
        existing.name = name;
        existing.details = details;
        savedId = existing.id;
      } else {
        savedId = makeId('staff');
        report.staff.push({ id: savedId, name, details });
      }
      renderStaff(report.staff);
    } else if (state.kind === 'request') {
      const details = fieldValue('#entry-details').trim().slice(0, 2000);
      if (details === '') return showEntryError('Enter the request details.', '#entry-details');
      const existing = state.id ? report.requests.find((entry) => entry.id === state.id) : undefined;
      if (existing) {
        existing.details = details;
        savedId = existing.id;
      } else {
        savedId = makeId('req');
        report.requests.push({ id: savedId, details });
      }
      renderRequests(report.requests);
    } else {
      const date = fieldValue('#entry-date');
      const employeeName = fieldValue('#entry-employee').trim().slice(0, 120);
      const coverDetails = fieldValue('#entry-details').trim().slice(0, 2000);
      if (!weekDayDates.includes(date)) return showEntryError('Pick a day within this week.', '#entry-date');
      if (employeeName === '') return showEntryError('Enter the employee name.', '#entry-employee');
      const existing = state.id ? report.sickness.find((entry) => entry.id === state.id) : undefined;
      if (existing) {
        existing.date = date;
        existing.employeeName = employeeName;
        existing.coverDetails = coverDetails;
        savedId = existing.id;
      } else {
        savedId = makeId('sick');
        report.sickness.push({ id: savedId, date, employeeName, coverDetails });
      }
      renderSickness(report.sickness);
    }

    persist();
    const opener = state.opener;
    entryDialogState = null;
    if (entryDialog.open) entryDialog.close();
    document.body.classList.toggle('modal-open', sectionModal.open);
    requestAnimationFrame(() => {
      const savedButton = content.querySelector<HTMLElement>(
        `[data-edit-entry="${state.kind}"][data-entry-id="${savedId}"]`,
      );
      const fallback = opener && opener.isConnected ? opener : null;
      (savedButton ?? fallback)?.focus();
    });
  };

  addMaintenanceBtn?.addEventListener('click', () => {
    openEntryDialog('maintenance', null, addMaintenanceBtn ?? null);
  });
  addIncidenceBtn?.addEventListener('click', () => {
    openEntryDialog('incidence', null, addIncidenceBtn ?? null);
  });
  addStaffBtn?.addEventListener('click', () => {
    openEntryDialog('staff', null, addStaffBtn ?? null);
  });
  addRequestBtn?.addEventListener('click', () => {
    openEntryDialog('request', null, addRequestBtn ?? null);
  });
  addSicknessBtn?.addEventListener('click', () => {
    openEntryDialog('sickness', null, addSicknessBtn ?? null);
  });

  content.querySelector<HTMLFormElement>('#entry-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    saveEntryDialog();
  });
  content.querySelector<HTMLButtonElement>('#entry-cancel')?.addEventListener('click', cancelEntryDialog);
  content.querySelector<HTMLButtonElement>('#entry-dialog-close')?.addEventListener('click', cancelEntryDialog);
  entryDialog.addEventListener('cancel', (event) => {
    if (event.target !== entryDialog) return;
    event.preventDefault();
    cancelEntryDialog();
  });
  entryDialog.addEventListener('click', (event) => {
    if (isDialogBackdropClick(entryDialog, event)) cancelEntryDialog();
  });

  sectionModalBody.addEventListener(
    'keydown',
    (event) => {
      if (weekEditable || event.key === 'Tab') return;
      const target = event.target as HTMLElement;
      if (!target.closest('textarea, input, select')) return;
      event.preventDefault();
      showEditLockMessage();
    },
    true,
  );

  sectionModalBody.addEventListener('click', async (event) => {
    const target = event.target as HTMLElement;
    if (!weekEditable) {
      if (
        target.closest(
          '[data-edit-entry], [data-remove-entry], textarea, input, select',
        )
      ) {
        showEditLockMessage();
      }
      return;
    }
    const editBtn = target.closest<HTMLButtonElement>('[data-edit-entry]');
    if (editBtn) {
      const kind = editBtn.dataset.editEntry as EntryKind;
      if (ENTRY_META[kind]) openEntryDialog(kind, editBtn.dataset.entryId ?? null, editBtn);
      return;
    }
    const removeBtn = target.closest<HTMLButtonElement>('[data-remove-entry]');
    if (!removeBtn) return;
    const kind = removeBtn.dataset.removeEntry as EntryKind;
    const id = removeBtn.dataset.entryId ?? '';
    if (!ENTRY_META[kind] || !id) return;
    const confirmed = await confirmAction({
      title: ENTRY_META[kind].removeQuestion,
      message: 'This removes it from this week’s report.',
      eyebrow: ENTRY_META[kind].eyebrow,
      confirmLabel: 'Remove',
      danger: true,
      icon: icons.trash,
    });
    if (!confirmed) return;
    const report = ensureReport();
    if (kind === 'maintenance') {
      report.maintenance = report.maintenance.filter((entry) => entry.id !== id);
      renderMaintenance(report.maintenance);
    } else if (kind === 'incidence') {
      report.incidences = report.incidences.filter((entry) => entry.id !== id);
      renderIncidences(report.incidences);
    } else if (kind === 'staff') {
      report.staff = report.staff.filter((entry) => entry.id !== id);
      renderStaff(report.staff);
    } else if (kind === 'request') {
      report.requests = report.requests.filter((entry) => entry.id !== id);
      renderRequests(report.requests);
    } else {
      report.sickness = report.sickness.filter((entry) => entry.id !== id);
      renderSickness(report.sickness);
    }
    persist();
    requestAnimationFrame(() => {
      content.querySelector<HTMLElement>(`#add-${kind}-btn`)?.focus();
    });
  });

  // Courier cash collection dialog
  const g4sDialog = content.querySelector<HTMLDialogElement>('#g4s-dialog')!;
  guardDialogBackdrop(g4sDialog);
  const g4sForm = content.querySelector<HTMLFormElement>('#g4s-form')!;
  const g4sDate = content.querySelector<HTMLSelectElement>('#g4s-date')!;
  const g4sAmount = content.querySelector<HTMLInputElement>('#g4s-amount')!;
  const g4sReceiptFile = content.querySelector<HTMLInputElement>('#g4s-receipt-file')!;
  const g4sReceiptLabel = content.querySelector<HTMLSpanElement>('#g4s-receipt-label')!;
  const g4sReceiptPreviewEl = content.querySelector<HTMLDivElement>('#g4s-receipt-preview')!;
  const g4sReceiptRemove = content.querySelector<HTMLButtonElement>('#g4s-receipt-remove')!;
  const g4sError = content.querySelector<HTMLParagraphElement>('#g4s-error')!;
  const g4sSave = content.querySelector<HTMLButtonElement>('#g4s-save')!;
  const g4sRemoveBtn = content.querySelector<HTMLButtonElement>('#g4s-remove')!;
  const g4sTriggerWrap = content.querySelector<HTMLDivElement>('#g4s-trigger-wrap');

  let g4sReceiptId: string | null = null;
  let g4sReceiptPreview: { dataUrl: string; name: string } | null = null;
  let g4sReceiptMissing = false;
  let g4sProcessing = false;
  let g4sSaving = false;
  const g4sPendingUploads = new Set<string>();

  const discardG4sPending = (): void => {
    if (g4sPendingUploads.size === 0) return;
    const ids = [...g4sPendingUploads];
    g4sPendingUploads.clear();
    void deleteReceipts(ids).catch((error) =>
      console.warn('Could not remove unsaved courier receipt', error),
    );
  };

  const clearG4sError = (): void => {
    g4sError.hidden = true;
    g4sError.textContent = '';
    g4sDialog.querySelectorAll('.has-error').forEach((el) => el.classList.remove('has-error'));
    g4sDialog.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.removeAttribute('aria-invalid'));
  };

  const showG4sError = (message: string, input?: HTMLElement): void => {
    clearG4sError();
    g4sError.textContent = message;
    g4sError.hidden = false;
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      input.closest('.field')?.classList.add('has-error');
      input.focus();
    }
  };

  const renderG4sReceiptPreview = (): void => {
    g4sReceiptPreviewEl.hidden = false;
    if (g4sProcessing) {
      g4sReceiptPreviewEl.innerHTML = `<span class="attachment-loading">${icons.spinner}<span>Preparing image…</span></span>`;
      g4sReceiptRemove.hidden = true;
      g4sReceiptLabel.textContent = 'Preparing…';
      return;
    }
    if (!g4sReceiptId) {
      g4sReceiptPreviewEl.hidden = true;
      g4sReceiptPreviewEl.innerHTML = '';
      g4sReceiptRemove.hidden = true;
      g4sReceiptLabel.textContent = 'Add receipt photo';
      return;
    }
    g4sReceiptRemove.hidden = false;
    g4sReceiptLabel.textContent = 'Replace receipt photo';
    if (g4sReceiptPreview) {
      g4sReceiptPreviewEl.innerHTML = `<div class="attachment-thumb-wrap"><img class="attachment-thumb" src="${esc(g4sReceiptPreview.dataUrl)}" alt="Courier receipt photo"></div><span class="g4s-receipt-name">${esc(g4sReceiptPreview.name)}</span>`;
    } else if (g4sReceiptMissing) {
      g4sReceiptPreviewEl.innerHTML = `<span class="attachment-missing">${icons.alert}<span>Receipt image missing</span></span>`;
    } else {
      g4sReceiptPreviewEl.innerHTML = `<span class="receipt-mini-placeholder">Loading receipt photo…</span>`;
    }
  };

  const loadG4sReceipt = async (id: string): Promise<void> => {
    try {
      const record = await getReceipt(id);
      if (!g4sDialog.open || g4sReceiptId !== id) return;
      if (record) {
        g4sReceiptPreview = { dataUrl: record.dataUrl, name: record.name };
        g4sReceiptMissing = false;
      } else {
        g4sReceiptPreview = null;
        g4sReceiptMissing = true;
      }
    } catch (error) {
      console.warn('Could not load courier receipt photo', error);
      if (!g4sDialog.open || g4sReceiptId !== id) return;
      g4sReceiptMissing = true;
    }
    renderG4sReceiptPreview();
  };

  const openG4sDialog = (): void => {
    const collection = currentReport().g4sCollection;
    g4sReceiptId = collection?.receiptId ?? null;
    g4sReceiptPreview = null;
    g4sReceiptMissing = false;
    g4sProcessing = false;
    g4sSaving = false;
    g4sPendingUploads.clear();
    clearG4sError();
    g4sDate.value =
      collection && weekDayDates.includes(collection.date)
        ? collection.date
        : isDateInWeek(today, weekStart)
          ? today
          : weekStart;
    g4sAmount.value = collection?.amount !== null && collection?.amount !== undefined ? String(collection.amount) : '';
    g4sRemoveBtn.hidden = collection === null;
    g4sReceiptFile.value = '';
    g4sSave.disabled = false;
    renderG4sReceiptPreview();
    if (!g4sDialog.open) {
      g4sDialog.showModal();
      document.body.classList.add('modal-open');
    }
    requestAnimationFrame(() => g4sDate.focus());
    if (g4sReceiptId) void loadG4sReceipt(g4sReceiptId);
  };

  g4sDialog.addEventListener('vsr-tutorial-g4s-receipt', (event) => {
    const record = (event as CustomEvent<{ record?: ReceiptRecord }>).detail?.record;
    if (!record || !g4sDialog.open) return;
    if (g4sReceiptId && g4sPendingUploads.has(g4sReceiptId)) {
      g4sPendingUploads.delete(g4sReceiptId);
    }
    g4sReceiptId = record.id;
    g4sReceiptPreview = { dataUrl: record.dataUrl, name: record.name };
    g4sReceiptMissing = false;
    g4sProcessing = false;
    clearG4sError();
    renderG4sReceiptPreview();
  });

  const updateG4sSummary = (): void => {
    if (!g4sTriggerWrap) return;
    g4sTriggerWrap.innerHTML = g4sTriggerHtml(currentReport().g4sCollection, currency, weekStart, today, weekEditable);
    void hydrateG4sThumb();
  };

  content.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('#open-g4s-btn')) {
      if (!weekEditable) {
        showEditLockMessage();
        return;
      }
      openG4sDialog();
    }
  });

  content.querySelector<HTMLButtonElement>('#g4s-close')?.addEventListener('click', () => {
    g4sDialog.close();
  });
  g4sDialog.addEventListener('click', (event) => {
    if (isDialogBackdropClick(g4sDialog, event)) g4sDialog.close();
  });
  g4sDialog.addEventListener('close', () => {
    discardG4sPending();
    document.body.classList.remove('modal-open');
    g4sProcessing = false;
  });
  g4sDate.addEventListener('change', clearG4sError);
  g4sAmount.addEventListener('input', clearG4sError);
  g4sReceiptFile.addEventListener('change', async () => {
    const file = g4sReceiptFile.files?.[0];
    g4sReceiptFile.value = '';
    if (!file) return;
    g4sProcessing = true;
    clearG4sError();
    renderG4sReceiptPreview();
    try {
      const compressed = await compressReceiptImage(file);
      const record: ReceiptRecord = {
        id: makeId('rcpt'),
        dataUrl: compressed.dataUrl,
        name: (file.name || 'g4s-receipt.jpg').slice(0, 255),
        createdAt: new Date().toISOString(),
      };
      await putReceipt(record);
      if (!g4sDialog.open) {
        void deleteReceipts([record.id]).catch(() => undefined);
        return;
      }
      const previous = g4sReceiptId;
      if (previous && g4sPendingUploads.has(previous)) {
        g4sPendingUploads.delete(previous);
        void deleteReceipts([previous]).catch(() => undefined);
      }
      g4sPendingUploads.add(record.id);
      g4sReceiptId = record.id;
      g4sReceiptPreview = { dataUrl: record.dataUrl, name: record.name };
      g4sReceiptMissing = false;
    } catch (error) {
      showG4sError(
        error instanceof Error ? error.message : 'Could not attach that receipt. Try again.',
      );
    } finally {
      g4sProcessing = false;
      if (g4sDialog.open) renderG4sReceiptPreview();
    }
  });
  g4sReceiptRemove.addEventListener('click', () => {
    const id = g4sReceiptId;
    if (!id) return;
    if (g4sPendingUploads.has(id)) {
      g4sPendingUploads.delete(id);
      void deleteReceipts([id]).catch((error) =>
        console.warn('Could not remove unsaved courier receipt', error),
      );
    }
    g4sReceiptId = null;
    g4sReceiptPreview = null;
    g4sReceiptMissing = false;
    clearG4sError();
    renderG4sReceiptPreview();
  });

  g4sForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (g4sSaving) return;
    if (g4sProcessing) {
      showG4sError('Wait for the receipt photo to finish preparing.');
      return;
    }
    clearG4sError();
    const date = g4sDate.value;
    if (!date) {
      showG4sError('Choose the collection date.', g4sDate);
      return;
    }
    if (!isValidISODate(date) || !isDateInWeek(date, weekStart)) {
      showG4sError('The collection date must be within this report week.', g4sDate);
      return;
    }
    const amount = parseNumberInput(g4sAmount.value);
    if (amount === null || amount <= 0) {
      showG4sError('Enter the total amount collected (greater than zero).', g4sAmount);
      return;
    }
    if (!g4sReceiptId) {
      showG4sError('Add a photo of the courier receipt.', g4sSave);
      return;
    }
    if (g4sReceiptMissing) {
      showG4sError(
        'The saved receipt image could not be found. Upload a new receipt photo.',
        g4sSave,
      );
      return;
    }
    const next: G4sCollection = {
      date,
      amount: roundMoney(amount),
      receiptId: g4sReceiptId,
    };
    const report = ensureReport();
    const previous = report.g4sCollection;
    const oldSavedId = previous?.receiptId ?? null;
    report.g4sCollection = next;
    g4sSaving = true;
    g4sSave.disabled = true;
    const ok = await ctx.save();
    g4sSaving = false;
    g4sSave.disabled = false;
    if (!ok) {
      report.g4sCollection = previous;
      showG4sError('Could not save the collection. Please try again.');
      return;
    }
    g4sPendingUploads.clear();
    if (g4sDialog.open) g4sDialog.close();
    if (oldSavedId && oldSavedId !== next.receiptId) {
      void deleteReceipts([oldSavedId]).catch((error) =>
        console.warn('Could not remove replaced courier receipt', error),
      );
    }
    updateG4sSummary();
  });

  g4sRemoveBtn.addEventListener('click', async () => {
    if (g4sSaving) return;
    const report = ensureReport();
    const previous = report.g4sCollection;
    if (!previous) return;
    const oldSavedId = previous.receiptId;
    report.g4sCollection = null;
    g4sSaving = true;
    g4sRemoveBtn.disabled = true;
    g4sSave.disabled = true;
    const ok = await ctx.save();
    g4sSaving = false;
    g4sRemoveBtn.disabled = false;
    g4sSave.disabled = false;
    if (!ok) {
      report.g4sCollection = previous;
      showG4sError('Could not remove the collection. Please try again.');
      return;
    }
    discardG4sPending();
    if (g4sDialog.open) g4sDialog.close();
    if (oldSavedId) {
      void deleteReceipts([oldSavedId]).catch((error) =>
        console.warn('Could not remove courier receipt', error),
      );
    }
    updateG4sSummary();
  });

  async function hydrateG4sThumb(): Promise<void> {
    const slot = content.querySelector<HTMLElement>('[data-g4s-thumb]');
    if (!slot) return;
    const id = slot.dataset.g4sThumb ?? '';
    if (!id) return;
    try {
      const record = await getReceipt(id);
      if (!slot.isConnected || slot.dataset.g4sThumb !== id) return;
      if (record) {
        slot.innerHTML = `<img class="g4s-thumb-img" src="${esc(record.dataUrl)}" alt="Courier receipt" title="${esc(record.name)}">`;
      } else {
        slot.innerHTML = `<span class="g4s-thumb-missing">Receipt missing</span>`;
      }
    } catch (error) {
      console.warn('Could not load courier receipt thumbnail', error);
    }
  }

  void hydrateG4sThumb();

  // Previous week totals dialog
  const previousWeeksDialog = content.querySelector<HTMLDialogElement>('#previous-weeks-dialog')!;
  guardDialogBackdrop(previousWeeksDialog);
  const previousWeeksForm = content.querySelector<HTMLFormElement>('#previous-weeks-form')!;
  const previousWeeksError = content.querySelector<HTMLParagraphElement>('#previous-weeks-error')!;
  const previousWeeksSave = content.querySelector<HTMLButtonElement>('#previous-weeks-save')!;
  let previousWeeksSaving = false;

  const clearPreviousWeeksError = (): void => {
    previousWeeksError.hidden = true;
    previousWeeksError.textContent = '';
    previousWeeksDialog
      .querySelectorAll('.has-error, [aria-invalid="true"]')
      .forEach((element) => {
        element.classList.remove('has-error');
        element.removeAttribute('aria-invalid');
      });
  };

  const showPreviousWeeksError = (message: string, input?: HTMLElement): void => {
    clearPreviousWeeksError();
    previousWeeksError.textContent = message;
    previousWeeksError.hidden = false;
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      input.closest('.previous-week-row')?.classList.add('has-error');
      input.focus();
    }
  };

  const closePreviousWeeksDialog = (): void => {
    if (previousWeeksDialog.open) previousWeeksDialog.close();
  };

  content.querySelector<HTMLButtonElement>('#open-previous-weeks-btn')?.addEventListener('click', () => {
    clearPreviousWeeksError();
    if (!previousWeeksDialog.open) {
      previousWeeksDialog.showModal();
      document.body.classList.add('modal-open');
    }
    requestAnimationFrame(() => {
      const inputs = [
        ...previousWeeksDialog.querySelectorAll<HTMLInputElement>('[data-previous-week-input]'),
      ];
      const target = inputs.find((input) => input.value === '') ?? inputs[0];
      target?.focus();
    });
  });
  content
    .querySelector<HTMLButtonElement>('#previous-weeks-close')
    ?.addEventListener('click', closePreviousWeeksDialog);
  previousWeeksDialog.addEventListener('cancel', (event) => {
    if (event.target !== previousWeeksDialog) return;
    event.preventDefault();
    if (!previousWeeksSaving) closePreviousWeeksDialog();
  });
  previousWeeksDialog.addEventListener('click', (event) => {
    if (!previousWeeksSaving && isDialogBackdropClick(previousWeeksDialog, event)) {
      closePreviousWeeksDialog();
    }
  });
  previousWeeksDialog.addEventListener('close', () => {
    if (!sectionModal.open && !g4sDialog.open && !entryDialog.open) {
      document.body.classList.remove('modal-open');
    }
  });

  previousWeeksForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (previousWeeksSaving) return;
    clearPreviousWeeksError();

    const updates = new Map<string, number | null>();
    const inputs = [
      ...previousWeeksForm.querySelectorAll<HTMLInputElement>('[data-previous-week-input]'),
    ];
    for (const input of inputs) {
      const week = input.dataset.previousWeekInput;
      if (!week) continue;
      const raw = input.value.trim();
      const parsed = parseNumberInput(raw);
      if (raw !== '' && (parsed === null || parsed < 0)) {
        showPreviousWeeksError(
          'Enter a valid amount of 0 or more, or leave the week blank.',
          input,
        );
        return;
      }
      updates.set(week, parsed === null ? null : roundMoney(parsed));
    }

    const originalState = new Map<
      string,
      { report: WeeklyReport; weeklyTakings: number | null; incomplete: boolean } | undefined
    >();
    for (const week of updates.keys()) {
      const existing = ctx.data.weeklyReports[week];
      originalState.set(
        week,
        existing
          ? {
              report: existing,
              weeklyTakings: existing.weeklyTakings,
              incomplete: existing.incomplete,
            }
          : undefined,
      );
    }

    for (const [week, value] of updates) {
      const hasDaily = weekDates(week).some((date) => Boolean(ctx.data.entries[date]));
      let report = ctx.data.weeklyReports[week];
      if (value === null) {
        if (!report) continue;
        report.weeklyTakings = null;
        report.incomplete = false;
        if (isWeeklyReportEmpty(report)) delete ctx.data.weeklyReports[week];
      } else {
        if (!report) {
          report = emptyWeeklyReport();
          ctx.data.weeklyReports[week] = report;
        }
        report.weeklyTakings = value;
        report.incomplete = !hasDaily;
      }
    }

    previousWeeksSaving = true;
    previousWeeksSave.disabled = true;
    previousWeeksSave.textContent = 'Saving…';
    const ok = await ctx.save();
    previousWeeksSaving = false;
    previousWeeksSave.disabled = false;
    previousWeeksSave.textContent = 'Save previous weeks';
    if (!ok) {
      for (const [week, original] of originalState) {
        if (!original) {
          delete ctx.data.weeklyReports[week];
        } else {
          original.report.weeklyTakings = original.weeklyTakings;
          original.report.incomplete = original.incomplete;
          ctx.data.weeklyReports[week] = original.report;
        }
      }
      showPreviousWeeksError('Could not save the previous week totals. Please try again.');
      return;
    }
    closePreviousWeeksDialog();
    ctx.render();
  });

  // If Preview sent us here with a report section, open it in the overlay.
  const jumpSection = ui.weeklySection;
  if (jumpSection) {
    delete ui.weeklySection;
    const section = content.querySelector<HTMLElement>(`[data-note-section="${jumpSection}"]`);
    if (section) openSectionModal(section);
  }
}
