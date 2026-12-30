import type { AppContext } from '../app';
import { deleteReceipts } from '../database';
import { startOfWeek, todayISO } from '../dates';
import { esc } from '../dom';
import { getDriveState } from '../drive-backup';
import { isValidCurrency } from '../format';
import { hasKnownDriveConnection } from '../google-drive';
import { icons } from '../icons';
import { isOfflineMode } from '../offline-mode';
import { collectOldImageReceiptIds, removeOldImageReferences } from '../retention';
import { isTutorialMode } from '../tutorial-mode';
import type { AppData, WeekStartDay } from '../types';

const CURRENCY_CODES = [
  'GBP', 'USD', 'EUR', 'CAD', 'AUD', 'NZD', 'JPY', 'CNY', 'INR', 'CHF',
  'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'ZAR', 'BRL', 'MXN',
  'SGD', 'HKD', 'AED', 'SAR', 'TRY', 'KRW', 'MYR', 'PHP', 'IDR', 'THB',
  'VND', 'ILS', 'CLP', 'COP', 'PEN', 'ARS',
];

export function renderSettings(root: HTMLElement, ctx: AppContext): void {
  const { data } = ctx;
  const settings = data.settings;
  const driveConnected =
    !isOfflineMode() &&
    !isTutorialMode() &&
    (getDriveState().connected === true || hasKnownDriveConnection());

  root.innerHTML = `
    <section class="page-head">
      <p class="eyebrow">Settings</p>
      <h1>Set up Vik's Store Report</h1>
    </section>

    <form class="settings-form" id="settings-form" novalidate autocomplete="off">
      <div class="settings-grid">
        <section class="card">
          <div class="card-head with-icon">
            <span class="icon-tile" aria-hidden="true">${icons.store}</span>
            <div>
              <h2>Store details</h2>
              <p class="muted">Shown at the top of every weekly report.</p>
            </div>
          </div>

          <div class="form-stack">
            <div class="field">
              <label for="s-store">Store name <span class="label-note">required</span></label>
              <input class="input" id="s-store" name="storeName" type="text" maxlength="120" placeholder="e.g. Riverside Books &amp; Coffee" value="${esc(settings.storeName)}">
            </div>
            <div class="field">
              <label for="s-manager">Manager name <span class="label-note">required</span></label>
              <input class="input" id="s-manager" name="managerName" type="text" maxlength="120" placeholder="e.g. Alex Morgan" value="${esc(settings.managerName)}">
            </div>
            <div class="field-grid">
              <div class="field">
                <label for="s-currency">Currency</label>
                <input class="input upper" id="s-currency" name="currency" type="text" maxlength="3" autocapitalize="characters" spellcheck="false" placeholder="GBP" value="${esc(settings.currency)}" list="currency-list">
                <datalist id="currency-list">
                  ${CURRENCY_CODES.map((code) => `<option value="${code}"></option>`).join('')}
                </datalist>
                <p class="field-hint">Three-letter ISO code, e.g. GBP, USD or EUR.</p>
              </div>
              <div class="field">
                <label for="s-weekstart">Week starts on</label>
                <select class="input" id="s-weekstart" name="weekStartsOn">
                  <option value="1" ${settings.weekStartsOn === 1 ? 'selected' : ''}>Monday</option>
                  <option value="0" ${settings.weekStartsOn === 0 ? 'selected' : ''}>Sunday</option>
                </select>
                <p class="field-hint">Controls how weeks are grouped in reports.</p>
              </div>
            </div>
            <div class="store-deposits">
              <h3>Cash deposits</h3>
              <p class="field-hint">Post Office deposits are always available on each daily summary. Turn on G4S if your store also has a weekly courier collection.</p>
              <label class="check-card" for="s-g4s">
                <input type="checkbox" id="s-g4s" ${settings.g4sEnabled ? 'checked' : ''}>
                <span>
                  <strong>G4S weekly collection</strong>
                  <small>Adds a G4S collection field to the weekly report. Collected once a week by courier.</small>
                </span>
              </label>
            </div>
            <div class="store-deposits">
              <h3>Previous week totals</h3>
              <p class="field-hint">Weekly comparisons use up to 13 weeks of totals. The Add previous week totals button is hidden once 13 weeks are recorded.</p>
              <label class="check-card" for="s-show-previous-weeks">
                <input type="checkbox" id="s-show-previous-weeks" ${settings.showPreviousWeeksAlways ? 'checked' : ''}>
                <span>
                  <strong>Show previous weeks always</strong>
                  <small>Keep the Add previous week totals button visible even after 13 weeks of data are recorded.</small>
                </span>
              </label>
              <div class="retention-action">
                <button type="button" class="btn ghost" id="delete-old-images-btn">${icons.trash}<span>Delete image files older than 13 weeks</span></button>
                <p class="field-hint">Removes receipt and attachment photos from older entries while keeping all data, totals and report text.</p>
                <p class="hint" id="delete-old-images-status" role="status" hidden></p>
                <p class="form-error" id="delete-old-images-error" role="alert" hidden></p>
              </div>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="card-head with-icon">
            <span class="icon-tile" aria-hidden="true">${icons.theme}</span>
            <div>
              <h2>Appearance</h2>
              <p class="muted">Choose how Vik’s Store Report looks.</p>
            </div>
          </div>

          <div class="field appearance-field">
            <label for="s-theme">Theme</label>
            <select class="input" id="s-theme" name="theme">
              <option value="light"${settings.theme === 'light' ? ' selected' : ''}>Light</option>
              <option value="dark"${settings.theme === 'dark' ? ' selected' : ''}>Dark</option>
              <option value="system"${settings.theme === 'system' ? ' selected' : ''}>System</option>
            </select>
            <p class="field-hint">System follows your device’s light or dark appearance.</p>
          </div>
        </section>
        ${
          driveConnected
            ? `<section class="card">
                 <div class="card-head with-icon">
                   <span class="icon-tile" aria-hidden="true">${icons.cloud}</span>
                   <div>
                     <h2>Reports</h2>
                     <p class="muted">Save generated reports to your connected Google Drive.</p>
                   </div>
                 </div>
                 <label class="check-card" for="s-save-reports-drive">
                   <input type="checkbox" id="s-save-reports-drive" ${settings.saveReportsToDrive ? 'checked' : ''}>
                   <span>
                     <strong>Save report to Drive after generating</strong>
                     <small>Adds each PDF to the “Saved reports” folder in your Google Drive.</small>
                   </span>
                 </label>
               </section>`
            : ''
        }
      </div>

      <p class="form-error" id="settings-error" role="alert" hidden></p>

      <div class="form-actions settings-save-status">
        <span class="save-state" id="settings-save-state" aria-live="polite">Saved automatically</span>
        <span class="hint">Changes save as you edit them.</span>
      </div>
    </form>

    <footer class="legal-footer">
      <a href="./privacy.html">Privacy Policy</a>
      <span aria-hidden="true">·</span>
      <a href="./terms.html">Terms of Service</a>
    </footer>
  `;

  const form = root.querySelector<HTMLFormElement>('#settings-form')!;
  const storeInput = root.querySelector<HTMLInputElement>('#s-store')!;
  const managerInput = root.querySelector<HTMLInputElement>('#s-manager')!;
  const currencyInput = root.querySelector<HTMLInputElement>('#s-currency')!;
  const weekStartSelect = root.querySelector<HTMLSelectElement>('#s-weekstart')!;
  const g4sInput = root.querySelector<HTMLInputElement>('#s-g4s')!;
  const showPreviousWeeksInput = root.querySelector<HTMLInputElement>('#s-show-previous-weeks')!;
  const saveReportsToDriveInput = root.querySelector<HTMLInputElement>('#s-save-reports-drive');
  const themeSelect = root.querySelector<HTMLSelectElement>('#s-theme')!;
  const deleteOldImagesBtn = root.querySelector<HTMLButtonElement>('#delete-old-images-btn')!;
  const deleteOldImagesStatus = root.querySelector<HTMLParagraphElement>('#delete-old-images-status')!;
  const deleteOldImagesError = root.querySelector<HTMLParagraphElement>('#delete-old-images-error')!;
  const errorEl = root.querySelector<HTMLParagraphElement>('#settings-error')!;
  const saveState = root.querySelector<HTMLSpanElement>('#settings-save-state')!;

  let savedTimer: number | undefined;

  const flashSaved = (): void => {
    saveState.textContent = 'Saved';
    saveState.classList.add('is-saved');
    window.clearTimeout(savedTimer);
    savedTimer = window.setTimeout(() => {
      if (!saveState.isConnected) return;
      saveState.textContent = 'Saved automatically';
      saveState.classList.remove('is-saved');
    }, 1600);
  };

  const clearFormError = (): void => {
    if (errorEl.hidden) return;
    errorEl.hidden = true;
    errorEl.textContent = '';
    root.querySelectorAll('.has-error').forEach((el) => el.classList.remove('has-error'));
    root.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.removeAttribute('aria-invalid'));
  };

  const showFormError = (message: string, input?: HTMLElement, focus = true): void => {
    root.querySelectorAll('.has-error').forEach((el) => el.classList.remove('has-error'));
    root.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.removeAttribute('aria-invalid'));
    errorEl.textContent = message;
    errorEl.hidden = false;
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      input.closest('.field')?.classList.add('has-error');
      if (focus) {
        input.focus();
        input.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
  };

  const persistSettings = (): void => {
    clearFormError();

    const storeName = storeInput.value.trim().slice(0, 120);
    const managerName = managerInput.value.trim().slice(0, 120);
    const currency = currencyInput.value.trim().toUpperCase();

    if (!storeName) {
      showFormError('Enter a store name.', storeInput, false);
      return;
    }
    if (!managerName) {
      showFormError('Enter a manager name.', managerInput, false);
      return;
    }
    if (!isValidCurrency(currency)) {
      showFormError(
        'Enter a valid three-letter currency code, like GBP, USD or EUR.',
        currencyInput,
        false,
      );
      return;
    }

    const nextWeekStartsOn: WeekStartDay = weekStartSelect.value === '0' ? 0 : 1;
    const previousWeekStartsOn = ctx.data.settings.weekStartsOn;
    const theme =
      themeSelect.value === 'dark' || themeSelect.value === 'light' ? themeSelect.value : 'system';

    ctx.data.settings = {
      storeName,
      managerName,
      currency,
      weekStartsOn: nextWeekStartsOn,
      theme,
      pdfPassword: ctx.data.settings.pdfPassword,
      postOfficeEnabled: true,
      g4sEnabled: g4sInput.checked,
      showPreviousWeeksAlways: showPreviousWeeksInput.checked,
      saveReportsToDrive: driveConnected && (saveReportsToDriveInput?.checked ?? false),
    };

    if (nextWeekStartsOn !== previousWeekStartsOn) {
      ctx.ui.weeklyWeekStart = startOfWeek(todayISO(), nextWeekStartsOn);
    }

    void ctx.save().then((ok) => {
      if (ok) flashSaved();
    });
  };

  const clearRetentionMessage = (): void => {
    deleteOldImagesStatus.hidden = true;
    deleteOldImagesStatus.textContent = '';
    deleteOldImagesError.hidden = true;
    deleteOldImagesError.textContent = '';
  };

  deleteOldImagesBtn.addEventListener('click', () => {
    clearRetentionMessage();
    const today = todayISO();
    const oldIds = collectOldImageReceiptIds(ctx.data, today);
    if (oldIds.length === 0) {
      deleteOldImagesStatus.textContent = 'There are no image files older than 13 weeks to delete.';
      deleteOldImagesStatus.hidden = false;
      return;
    }
    const confirmed = window.confirm(
      `Delete image files older than 13 weeks?\n\n${oldIds.length} image file${oldIds.length === 1 ? '' : 's'} will be removed from older entries. All data, totals and report text are kept.\n\nThis cannot be undone.`,
    );
    if (!confirmed) return;

    const previousEntries = JSON.parse(JSON.stringify(ctx.data.entries)) as AppData['entries'];
    const previousWeeklyReports = JSON.parse(
      JSON.stringify(ctx.data.weeklyReports),
    ) as AppData['weeklyReports'];
    const removedIds = removeOldImageReferences(ctx.data, today);
    deleteOldImagesBtn.disabled = true;

    void ctx.save().then(async (ok) => {
      if (!ok) {
        ctx.data.entries = previousEntries;
        ctx.data.weeklyReports = previousWeeklyReports;
        deleteOldImagesError.textContent =
          'Could not save the image cleanup. Check device storage and try again.';
        deleteOldImagesError.hidden = false;
        deleteOldImagesBtn.disabled = false;
        return;
      }
      let deleteFailed = false;
      try {
        await deleteReceipts(removedIds);
      } catch (error) {
        console.warn('Could not delete old receipt images', error);
        deleteFailed = true;
      }
      if (removedIds.length === 0) {
        deleteOldImagesStatus.textContent =
          'Old image links were removed; the remaining images are still used by newer entries.';
      } else {
        deleteOldImagesStatus.textContent = deleteFailed
          ? `Removed old image links, but could not delete ${removedIds.length} image file${removedIds.length === 1 ? '' : 's'} from this device.`
          : `Deleted ${removedIds.length} image file${removedIds.length === 1 ? '' : 's'} older than 13 weeks.`;
      }
      deleteOldImagesStatus.hidden = false;
      deleteOldImagesBtn.disabled = false;
    });
  });

  form.addEventListener('input', () => {
    clearFormError();
    persistSettings();
  });

  form.addEventListener('change', (event) => {
    const target = event.target as HTMLElement;
    if (target === currencyInput) currencyInput.value = currencyInput.value.trim().toUpperCase();
    persistSettings();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    persistSettings();
  });
}
