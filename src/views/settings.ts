import type { AppContext } from '../app';
import { startOfWeek, todayISO } from '../dates';
import { esc } from '../dom';
import { SUPPORTED_CURRENCIES, isSupportedCurrency, normalizeCurrency } from '../format';
import { icons } from '../icons';
import type { WeekStartDay } from '../types';

export function renderSettings(root: HTMLElement, ctx: AppContext): void {
  const { data } = ctx;
  const settings = data.settings;
  const currentCurrency = normalizeCurrency(settings.currency);

  root.innerHTML = `
    <section class="page-head">
      <p class="eyebrow">Settings</p>
    </section>

    <form class="settings-form" id="settings-form" novalidate autocomplete="off">
      <div class="settings-grid">
        <section class="card">
          <div class="card-head with-icon">
            <span class="icon-tile" aria-hidden="true">${icons.store}</span>
            <div>
              <h2>Store details</h2>
            </div>
          </div>

          <div class="form-stack">
            <div class="field">
              <label for="s-store">Store name</label>
              <input class="input" id="s-store" name="storeName" type="text" maxlength="120" placeholder="e.g. Riverside Books &amp; Coffee" value="${esc(settings.storeName)}">
            </div>
            <div class="field">
              <label for="s-manager">Manager name</label>
              <input class="input" id="s-manager" name="managerName" type="text" maxlength="120" placeholder="e.g. Alex Morgan" value="${esc(settings.managerName)}">
            </div>
            <div class="field-grid">
              <div class="field">
                <label for="s-currency">Currency</label>
                <select class="input" id="s-currency" name="currency">
                  ${SUPPORTED_CURRENCIES.map(
                    (code) =>
                      `<option value="${code}"${currentCurrency === code ? ' selected' : ''}>${code}</option>`,
                  ).join('')}
                </select>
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
              <p class="field-hint">Post Office deposits are always available on each daily summary. Turn on courier cash collection if a courier collects cash from your store each week.</p>
              <label class="check-card" for="s-g4s">
                <input type="checkbox" id="s-g4s" ${settings.g4sEnabled ? 'checked' : ''}>
                <span>
                  <strong>Courier cash collection</strong>
                  <small>Adds a weekly courier cash collection field to the weekly report.</small>
                </span>
              </label>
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
      </div>

      <p class="form-error" id="settings-error" role="alert" hidden></p>
    </form>
  `;

  const form = root.querySelector<HTMLFormElement>('#settings-form')!;
  const storeInput = root.querySelector<HTMLInputElement>('#s-store')!;
  const managerInput = root.querySelector<HTMLInputElement>('#s-manager')!;
  const currencySelect = root.querySelector<HTMLSelectElement>('#s-currency')!;
  const weekStartSelect = root.querySelector<HTMLSelectElement>('#s-weekstart')!;
  const g4sInput = root.querySelector<HTMLInputElement>('#s-g4s')!;
  const themeSelect = root.querySelector<HTMLSelectElement>('#s-theme')!;
  const errorEl = root.querySelector<HTMLParagraphElement>('#settings-error')!;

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
    const currency = currencySelect.value;

    if (!storeName) {
      showFormError('Enter a store name.', storeInput, false);
      return;
    }
    if (!managerName) {
      showFormError('Enter a manager name.', managerInput, false);
      return;
    }
    if (!isSupportedCurrency(currency)) {
      showFormError('Choose GBP, USD or EUR.', currencySelect, false);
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
    };

    if (nextWeekStartsOn !== previousWeekStartsOn) {
      ctx.ui.weeklyWeekStart = startOfWeek(todayISO(), nextWeekStartsOn);
    }

    void ctx.save().then((ok) => {
      if (ok) window.dispatchEvent(new CustomEvent('vsr-settings-saved'));
    });
  };

  form.addEventListener('input', () => {
    clearFormError();
    persistSettings();
  });

  form.addEventListener('change', () => {
    persistSettings();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    persistSettings();
  });
}
