import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../src/app';
import { emptyData } from '../src/store';
import { renderSettings } from '../src/views/settings';
import {
  NEWER_DATA_RESTORE_PROMPT,
  buildRestoreConfirmation,
  buildRestorePrompt,
  isLocalDataNewerThanBackup,
} from '../src/backup-overlay';
import { sampleData, sampleReceipts } from './helpers';

const settingsView = readFileSync(new URL('../src/views/settings.ts', import.meta.url), 'utf8');
const backupOverlay = readFileSync(new URL('../src/backup-overlay.ts', import.meta.url), 'utf8');
const mainScript = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

interface FakeControl {
  value: string;
  checked: boolean;
  hidden: boolean;
  textContent: string;
  classList: { add: (name: string) => void; remove: (name: string) => void };
  addEventListener: (type: string, listener: (event: unknown) => void) => void;
  dispatch: (type: string, event?: unknown) => void;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  closest: (selector: string) => { classList: { add: (name: string) => void } } | null;
  focus: () => void;
  scrollIntoView: () => void;
}

function createControl(initial: Partial<FakeControl> = {}): FakeControl {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const classList = { add: () => {}, remove: () => {} };
  return {
    value: '',
    checked: false,
    hidden: false,
    textContent: '',
    classList,
    addEventListener: (type, listener) => {
      const existing = listeners.get(type) ?? [];
      existing.push(listener);
      listeners.set(type, existing);
    },
    dispatch: (type, event) => {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
    setAttribute: () => {},
    removeAttribute: () => {},
    closest: () => ({ classList }),
    focus: () => {},
    scrollIntoView: () => {},
    ...initial,
  };
}

function renderSettingsView(currency: string) {
  const data = emptyData();
  data.settings.currency = currency;
  const save = vi.fn(async () => true);
  const ctx: AppContext = {
    data,
    ui: { dailyDate: '2026-12-21', weeklyWeekStart: '2026-12-21' },
    save,
    replaceData: vi.fn(async () => true),
    navigate: vi.fn(),
    render: vi.fn(),
  };
  const form = createControl();
  const store = createControl();
  const manager = createControl();
  const currencyControl = createControl({ value: currency });
  const weekStart = createControl({ value: '1' });
  const g4s = createControl();
  const theme = createControl({ value: 'light' });
  const error = createControl({ hidden: true });
  const controls: Record<string, FakeControl> = {
    '#settings-form': form,
    '#s-store': store,
    '#s-manager': manager,
    '#s-currency': currencyControl,
    '#s-weekstart': weekStart,
    '#s-g4s': g4s,
    '#s-theme': theme,
    '#settings-error': error,
  };
  const root = {
    innerHTML: '',
    querySelector: (selector: string) => controls[selector] ?? null,
    querySelectorAll: (_selector: string): FakeControl[] => [],
  };
  renderSettings(root as unknown as HTMLElement, ctx);
  return { root, data, save, form, store, manager, currencyControl, error };
}

function currencyOptions(html: string) {
  const select = html.match(/<select[^>]*id="s-currency"[\s\S]*?<\/select>/)?.[0] ?? '';
  const options = [...select.matchAll(/<option value="([^"]+)"([^>]*)>([^<]*)<\/option>/g)].map(
    (match) => ({
      value: match[1],
      label: match[3],
      selected: /\bselected\b/.test(match[2]),
    }),
  );
  return { select, options };
}

describe('restore confirmations', () => {
  it('describes a local backup file with current and imported counts', () => {
    const imported = { data: sampleData(), receipts: sampleReceipts().slice(0, 2) };
    const message = buildRestoreConfirmation(emptyData(), 0, imported, {
      filename: 'viks-backup.zip',
    });

    expect(message).toContain('with the backup “viks-backup.zip”');
    expect(message).toContain('0 daily summaries, 0 weekly reports and 0 receipt images');
    expect(message).toContain(`${Object.keys(imported.data.entries).length} daily summaries`);
    expect(message).toContain('2 receipt images');
  });

  it('asks only when local data is more recent than the Drive backup', () => {
    const current = sampleData();
    const imported = { data: emptyData(), receipts: [] };
    const newer = buildRestorePrompt(current, [], imported, {
      fromDrive: true,
      modifiedTime: '2026-12-25T17:00:00.000Z',
    });
    const older = buildRestorePrompt(current, [], imported, {
      fromDrive: true,
      modifiedTime: '2026-12-30T15:44:00.000Z',
    });
    const sameTime = buildRestorePrompt(current, [], imported, {
      fromDrive: true,
      modifiedTime: '2026-12-25T18:00:00.000Z',
    });

    expect(newer).toBe(NEWER_DATA_RESTORE_PROMPT);
    expect(newer).toBe('Current data is more recent than this backup.\n\nDo you want to proceed?');
    expect(older).toBeNull();
    expect(sameTime).toBeNull();
  });

  it('uses receipt timestamps when deciding whether local data is newer', () => {
    const receipts = sampleReceipts();
    expect(
      isLocalDataNewerThanBackup(emptyData(), receipts, '2026-12-24T17:00:00.000Z'),
    ).toBe(true);
    expect(
      isLocalDataNewerThanBackup(emptyData(), receipts, '2026-12-24T18:00:00.000Z'),
    ).toBe(false);
    expect(isLocalDataNewerThanBackup(emptyData(), [], 'not-a-date')).toBe(false);
    expect(isLocalDataNewerThanBackup(emptyData(), [], undefined)).toBe(false);
  });

  it('still confirms local file imports with the detailed warning', () => {
    const imported = { data: emptyData(), receipts: [] };
    const message = buildRestorePrompt(sampleData(), [], imported, {
      filename: 'viks-backup.zip',
    });
    expect(message).toContain('Replace all current data and images with the backup “viks-backup.zip”?');
  });
});

describe('Google Drive backup card status copy', () => {
  it('shows only the last-backup line when a backup timestamp exists', () => {
    expect(backupOverlay).toContain('statusText = `Backed up ${esc(autoTime)}.`;');
    expect(backupOverlay).toContain('<p class="backup-block-hint">${statusText}</p>');
  });

  it('shows a concise fallback when no backup has been completed yet', () => {
    expect(backupOverlay).toContain("statusText = 'No backup yet';");
    expect(backupOverlay).not.toContain('Automatic backups start after your next change.');
  });

  it('removes the folder wrapper and other-device presence copy', () => {
    expect(backupOverlay).not.toContain('Connected — backups are saved in');
    expect(backupOverlay).not.toContain('VSR Backups');
    expect(backupOverlay).not.toContain('This Google account is also signed in on');
    expect(backupOverlay).not.toContain('drivePresenceMessage');
    expect(backupOverlay).not.toContain('DRIVE_BACKUP_FOLDER');
    expect(backupOverlay).not.toContain('DrivePresence');
  });

  it('keeps the Drive card actions and encryption password controls intact', () => {
    expect(backupOverlay).toContain('id="drive-backup-btn"');
    expect(backupOverlay).toContain('<span>Back up now</span>');
    expect(backupOverlay).toContain('id="drive-restore-auto-btn"');
    expect(backupOverlay).toContain('<span>Restore backup</span>');
    expect(backupOverlay).toContain('id="drive-disconnect-btn"');
    expect(backupOverlay).toContain('<span>Log out</span>');
    expect(backupOverlay).toContain('id="s-password"');
    expect(backupOverlay).toContain('<span>Delete all data</span>');
  });
});

describe('settings save feedback', () => {
  it('removes the static save status text and its styles', () => {
    expect(settingsView).not.toContain('Saved automatically');
    expect(settingsView).not.toContain('Changes save as you edit them.');
    expect(settingsView).not.toContain('settings-save-status');
    expect(settingsView).not.toContain('settings-save-state');
    expect(styles).not.toContain('.save-state');
    expect(styles).not.toContain('.settings-save-status');
  });

  it('shows the transient toast only after settings save succeeds', () => {
    expect(settingsView).toMatch(
      /void ctx\.save\(\)\.then\(\(ok\) => \{\s*if \(ok\) window\.dispatchEvent\(new CustomEvent\('vsr-settings-saved'\)\);\s*\}\);/,
    );
    expect(mainScript).toContain("window.addEventListener('vsr-settings-saved'");
    expect(mainScript).toContain("showConnectionStatus('Changes saved', true)");
    expect(mainScript).toContain('if (offlineConnectionMessage) showConnectionOffline(offlineConnectionMessage);');
  });
});

describe('settings copy', () => {
  it('omits the Store details subtitle and uses courier cash collection wording', () => {
    const { root } = renderSettingsView('GBP');
    expect(root.innerHTML).not.toContain('Shown at the top of every weekly report.');
    expect(root.innerHTML).toContain('Courier cash collection');
    expect(root.innerHTML).not.toContain('G4S');
  });
});

describe('currency setting', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders a select with only GBP, USD and EUR', () => {
    const { root } = renderSettingsView('GBP');
    const { select, options } = currencyOptions(root.innerHTML);
    expect(select).toContain('id="s-currency"');
    expect(select).toContain('name="currency"');
    expect(options).toEqual([
      { value: 'GBP', label: 'GBP', selected: true },
      { value: 'USD', label: 'USD', selected: false },
      { value: 'EUR', label: 'EUR', selected: false },
    ]);
  });

  it('preserves supported saved values and falls back safely to GBP', () => {
    for (const [saved, expected] of [
      ['USD', 'USD'],
      ['EUR', 'EUR'],
    ] as const) {
      const { root } = renderSettingsView(saved);
      const selected = currencyOptions(root.innerHTML).options.filter((option) => option.selected);
      expect(selected.map((option) => option.value)).toEqual([expected]);
    }
    for (const saved of ['', 'ZAR', 'jpy']) {
      const { root } = renderSettingsView(saved);
      const selected = currencyOptions(root.innerHTML).options.filter((option) => option.selected);
      expect(selected.map((option) => option.value)).toEqual(['GBP']);
    }
  });

  it('removes the manual ISO code input, list, hint and uppercase styling', () => {
    expect(settingsView).not.toContain('CURRENCY_CODES');
    expect(settingsView).not.toContain('datalist');
    expect(settingsView).not.toContain('currency-list');
    expect(settingsView).not.toContain('Three-letter ISO code');
    expect(settingsView).not.toContain('input upper');
    expect(settingsView).not.toContain('autocapitalize');
    expect(settingsView).not.toContain('toUpperCase');
    expect(styles).not.toContain('.input.upper');
  });

  it('saves only supported currencies through the existing save flow', async () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { dispatchEvent });
    const { form, store, manager, currencyControl, error, data, save } =
      renderSettingsView('GBP');
    store.value = 'Riverside Books';
    manager.value = 'Alex Morgan';
    currencyControl.value = 'EUR';

    form.dispatch('submit', { preventDefault: () => {} });
    await Promise.resolve();

    expect(save).toHaveBeenCalledTimes(1);
    expect(data.settings.currency).toBe('EUR');
    expect(dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'vsr-settings-saved' }),
    );

    currencyControl.value = 'ZAR';
    form.dispatch('submit', { preventDefault: () => {} });
    expect(save).toHaveBeenCalledTimes(1);
    expect(data.settings.currency).toBe('EUR');
    expect(error.hidden).toBe(false);
    expect(error.textContent).toBe('Choose GBP, USD or EUR.');
  });
});
