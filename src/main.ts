import type { AppContext, Tab, UiState } from './app';
import { aboutDialogHtml, initAboutDialog } from './about';
import {
  backupOverlayHtml,
  buildRestorePrompt,
  initBackupOverlay,
} from './backup-overlay';
import { getBackupStatusDisplay } from './backup-status';
import {
  backupNeedsPassword,
  parseBackupFile,
  tryParseEncryptedBackupWithPassword,
  type ImportedBackup,
} from './backup';
import { startOfWeek, todayISO } from './dates';
import { initAppUpdateHandler, showPendingUpdateAnimation } from './app-update';
import { esc, isDialogBackdropClick } from './dom';
import { confirmAction } from './confirm';
import { icons } from './icons';
import {
  deleteReceipts,
  getAllReceipts,
  loadDatabaseData,
  readDatabaseSnapshot,
  replaceDatabaseData,
  saveAppData,
} from './database';
import {
  adoptRemoteBackupBaseline,
  clearPendingAutoBackup,
  getDriveState,
  initDriveBackup,
  refreshDriveBackupInfo,
  restoreDriveBackupBytes,
  scheduleAutoBackup,
  setDriveAutoRestoreHandler,
  setDriveConflictHandler,
  type DriveConflictChoice,
  type DriveConflictInfo,
} from './drive-backup';
import { hasKnownDriveConnection, markDriveConnected, verifyDriveAccess } from './google-drive';
import {
  acquireCrossDeviceAccess,
  ensureActiveCrossDeviceLease,
  isCrossDeviceLocked,
} from './cross-device-lock';
import { acquireInstanceLock } from './instance-lock';
import { markOnboardingSeen, startOnboardingTour, shouldShowOnboarding } from './onboarding';
import { isOfflineMode, clearOfflineMode } from './offline-mode';
import { collectExpiredAttachmentIds } from './retention';
import { shouldShowSetupWizard, startSetupWizard } from './setup-wizard';
import { collectReceiptIds, countWeeklyReports, emptyData, normalizeData } from './store';
import { applyTheme, watchSystemTheme } from './theme';
import {
  TUTORIAL_SETUP_VALUES,
  exitTutorial,
  isTutorialEditingUnlocked,
  isTutorialMode,
  unlockTutorialEditing,
} from './tutorial-mode';
import { APP_NAME, type AppData, type ReceiptRecord } from './types';
import { APP_RELEASE } from './version';
import { renderDaily } from './views/daily';
import { renderPreview } from './views/preview';
import { renderSettings } from './views/settings';
import { getTopbarControls } from './topbar-controls';
import { renderWeekly } from './views/weekly';
import './styles.css';

const TABS: Tab[] = ['daily', 'weekly', 'preview', 'settings'];
const TAB_LABELS: Record<Tab, string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  preview: 'Preview',
  settings: 'Settings',
};
const TAB_ICONS: Record<Tab, string> = {
  daily: icons.calendar,
  weekly: icons.report,
  preview: icons.eye,
  settings: icons.settings,
};
const TAB_TITLES: Record<Tab, string> = {
  daily: `Daily summary · ${APP_NAME}`,
  weekly: `Weekly report · ${APP_NAME}`,
  preview: `Report preview · ${APP_NAME}`,
  settings: `Settings · ${APP_NAME}`,
};

function isTab(value: string): value is Tab {
  return (TABS as string[]).includes(value);
}

let data: AppData = emptyData();

const ui: UiState = {
  dailyDate: todayISO(),
  weeklyWeekStart: startOfWeek(todayISO(), data.settings.weekStartsOn),
};

const appEl = document.querySelector<HTMLDivElement>('#app')!;
const tutorialMode = isTutorialMode();
let offlineMode = isOfflineMode();

document.addEventListener(
  'beforeinput',
  (event) => {
    if (!tutorialMode || isTutorialEditingUnlocked()) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-tutorial-editable]')) return;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    ) {
      event.preventDefault();
    }
  },
  true,
);

window.addEventListener('vsr-drive-error', (event) => {
  const message = (event as CustomEvent<{ message?: string }>).detail?.message;
  if (!message) return;
  console.warn(message);
  if (/changed on another device/i.test(message)) return;
  showAppError(message);
});

window.addEventListener('vsr-app-notice', (event) => {
  const message = (event as CustomEvent<{ message?: string }>).detail?.message;
  if (!message) return;
  showTransientAppNotice(message);
});

window.addEventListener('vsr-settings-saved', () => {
  showSettingsSavedStatus();
});

let appNoticeTimer: number | undefined;
let connectionStatusTimer: number | undefined;
let offlineConnectionMessage: string | null = null;
let redirectingToConnect = false;

window.addEventListener('vsr-drive-auth-required', () => {
  if (redirectingToConnect || tutorialMode || offlineMode) return;
  // The delete dialog catches this failure itself so the user can choose a local-only delete.
  if (document.querySelector('#clear-dialog')?.hasAttribute('open')) return;
  redirectingToConnect = true;
  window.location.replace(new URL('./connect.html', window.location.href).toString());
});

function showAppError(message: string): void {
  const banner = document.querySelector<HTMLDivElement>('#app-error-banner');
  const text = document.querySelector<HTMLSpanElement>('#app-error-banner-text');
  const dismiss = document.querySelector<HTMLButtonElement>('#app-error-dismiss-btn');
  const timer = document.querySelector<HTMLSpanElement>('#app-notice-timer');
  if (!banner || !text || !dismiss || !timer) return;
  if (appNoticeTimer !== undefined) window.clearTimeout(appNoticeTimer);
  appNoticeTimer = undefined;
  timer.hidden = true;
  timer.classList.remove('is-running');
  dismiss.hidden = false;
  text.textContent = message;
  banner.hidden = false;
  banner.scrollIntoView({ block: 'nearest' });
}

function showTransientAppNotice(message: string): void {
  const banner = document.querySelector<HTMLDivElement>('#app-error-banner');
  const text = document.querySelector<HTMLSpanElement>('#app-error-banner-text');
  const dismiss = document.querySelector<HTMLButtonElement>('#app-error-dismiss-btn');
  const timer = document.querySelector<HTMLSpanElement>('#app-notice-timer');
  if (!banner || !text || !dismiss || !timer) return;
  if (appNoticeTimer !== undefined) window.clearTimeout(appNoticeTimer);
  text.textContent = message;
  dismiss.hidden = true;
  banner.hidden = false;
  timer.hidden = false;
  timer.classList.remove('is-running');
  void timer.offsetWidth;
  timer.classList.add('is-running');
  window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  banner.focus({ preventScroll: true });
  appNoticeTimer = window.setTimeout(() => {
    appNoticeTimer = undefined;
    banner.hidden = true;
    timer.hidden = true;
    timer.classList.remove('is-running');
    dismiss.hidden = false;
  }, 2000);
}

/** The app always opens on the Daily view. */
function defaultTab(): Tab {
  return 'daily';
}

function hasAnyData(): boolean {
  return Object.keys(data.entries).length > 0 || countWeeklyReports(data) > 0;
}

function maybeStartOnboarding(): void {
  if (!shouldShowOnboarding(hasAnyData())) return;
  const tab = tabFromHash() ?? defaultTab();
  if (tab !== 'daily') return;
  requestAnimationFrame(() => startOnboardingTour());
}

function skipTutorialToTrial(): void {
  data.settings = {
    ...data.settings,
    storeName: TUTORIAL_SETUP_VALUES.storeName,
    managerName: TUTORIAL_SETUP_VALUES.managerName,
    pdfPassword: TUTORIAL_SETUP_VALUES.pdfPassword,
    postOfficeEnabled: true,
    g4sEnabled: TUTORIAL_SETUP_VALUES.g4sEnabled,
  };
  unlockTutorialEditing();
  document.body.classList.add('tutorial-complete');
  ctx.render();
}

function startupOnboarding(): void {
  if (shouldShowSetupWizard(data.settings)) {
    requestAnimationFrame(() => {
      startSetupWizard({
        tutorial: tutorialMode ? { onSkip: skipTutorialToTrial } : undefined,
        async onSave(values) {
          data.settings = {
            ...data.settings,
            storeName: values.storeName,
            managerName: values.managerName,
            pdfPassword: values.pdfPassword,
            postOfficeEnabled: true,
            g4sEnabled: values.g4sEnabled,
          };
          const saved = await ctx.save();
          return saved;
        },
        async onImportBackup(imported) {
          if (tutorialMode) return false;
          if (!(await ctx.replaceData(imported.data, imported.receipts))) return false;
          scheduleAutoBackup();
          ctx.render();
          return true;
        },
        onDone(imported) {
          if (imported) {
            markOnboardingSeen();
            return;
          }
          if (tutorialMode) {
            ctx.render();
            requestAnimationFrame(() => {
              void import('./tutorial-flow').then(({ startTutorialFlow }) => startTutorialFlow());
            });
            return;
          }
          requestAnimationFrame(() => startOnboardingTour());
        },
      });
    });
    return;
  }
  if (tutorialMode) return;
  maybeStartOnboarding();
}

function tabFromHash(): Tab | null {
  const raw = location.hash.replace(/^#\/?/, '');
  return isTab(raw) ? raw : null;
}

let shellBuilt = false;
let booted = false;
let viewEl: HTMLElement;
let lastRenderedTab: Tab | null = null;
let openBackupsOverlay: (() => void) | null = null;

function initTutorialExitFab(): void {
  appEl.querySelector<HTMLButtonElement>('#tutorial-exit-fab')?.addEventListener('click', () => {
    exitTutorial();
  });
}

function initBackupStatusButton(root: HTMLElement): void {
  const button = root.querySelector<HTMLButtonElement>('#backup-status-btn');
  const icon = button?.querySelector<HTMLSpanElement>('.backup-status-icon');
  if (!button || !icon) return;

  let recentBackup = false;
  let recentTimer: number | undefined;
  let observedLastBackupAt = getDriveState().lastBackupAt;
  let renderedTone = '';

  const renderStatus = (): void => {
    const state = getDriveState();
    if (state.lastBackupAt && state.lastBackupAt !== observedLastBackupAt) {
      observedLastBackupAt = state.lastBackupAt;
      recentBackup = true;
      if (recentTimer !== undefined) window.clearTimeout(recentTimer);
      recentTimer = window.setTimeout(() => {
        recentTimer = undefined;
        recentBackup = false;
        renderStatus();
      }, 5000);
    } else if (!state.lastBackupAt && recentBackup) {
      observedLastBackupAt = null;
      if (recentTimer !== undefined) {
        window.clearTimeout(recentTimer);
        recentTimer = undefined;
      }
      recentBackup = false;
    }
    const display = getBackupStatusDisplay(state, recentBackup);
    button.dataset.tone = display.tone;
    if (renderedTone !== display.tone) {
      renderedTone = display.tone;
      icon.innerHTML =
        display.tone === 'busy'
          ? icons.refresh
          : display.tone === 'done'
            ? icons.check
            : display.tone === 'paused'
              ? icons.alert
              : icons.cloud;
    }
    button.title = `${display.title} — open backup settings`;
    button.setAttribute('aria-label', `${display.title}. Open backup settings.`);
  };

  window.addEventListener('vsr-drive-state', renderStatus);
  renderStatus();
  button.addEventListener('click', () => openBackupsOverlay?.());
}

function driveConflictDialogHtml(): string {
  return `<dialog class="backup-dialog drive-conflict-dialog" id="drive-conflict-dialog" aria-labelledby="drive-conflict-title">
    <div class="backup-dialog-card">
      <div class="backup-dialog-head">
        <div>
          <p class="eyebrow">Google Drive backup</p>
          <h2 id="drive-conflict-title">Backup changed on another device</h2>
        </div>
      </div>
      <p class="muted" id="drive-conflict-message"></p>
      <div class="field" id="drive-conflict-password-field" hidden>
        <label for="drive-conflict-password">Encryption password for the Drive backup</label>
        <input class="input" id="drive-conflict-password" type="password" maxlength="256" autocomplete="off" spellcheck="false" autocapitalize="off">
      </div>
      <p class="form-error" id="drive-conflict-error" role="alert" hidden></p>
      <div class="backup-dialog-actions">
        <button type="button" class="btn ghost" id="drive-conflict-cancel">Not now</button>
        <button type="button" class="btn ghost" id="drive-conflict-remote">Restore Drive backup</button>
        <button type="button" class="btn primary" id="drive-conflict-local">Overwrite Drive with this device</button>
      </div>
    </div>
  </dialog>`;
}

function initDriveConflictDialog(): void {
  const dialog = appEl.querySelector<HTMLDialogElement>('#drive-conflict-dialog');
  const message = appEl.querySelector<HTMLParagraphElement>('#drive-conflict-message');
  const passwordField = appEl.querySelector<HTMLDivElement>('#drive-conflict-password-field');
  const passwordInput = appEl.querySelector<HTMLInputElement>('#drive-conflict-password');
  const errorEl = appEl.querySelector<HTMLParagraphElement>('#drive-conflict-error');
  const cancelBtn = appEl.querySelector<HTMLButtonElement>('#drive-conflict-cancel');
  const remoteBtn = appEl.querySelector<HTMLButtonElement>('#drive-conflict-remote');
  const localBtn = appEl.querySelector<HTMLButtonElement>('#drive-conflict-local');
  if (
    !dialog ||
    !message ||
    !passwordField ||
    !passwordInput ||
    !errorEl ||
    !cancelBtn ||
    !remoteBtn ||
    !localBtn
  ) {
    return;
  }

  let resolver: ((choice: DriveConflictChoice) => void) | null = null;
  let currentConflict: DriveConflictInfo | null = null;
  let pendingFile: Awaited<ReturnType<typeof restoreDriveBackupBytes>> | null = null;
  let busy = false;

  const clearError = (): void => {
    errorEl.hidden = true;
    errorEl.textContent = '';
    passwordInput.closest('.field')?.classList.remove('has-error');
    passwordInput.removeAttribute('aria-invalid');
  };
  const showError = (text: string): void => {
    clearError();
    errorEl.textContent = text;
    errorEl.hidden = false;
  };
  const syncButtons = (): void => {
    cancelBtn.disabled = busy;
    localBtn.disabled = busy;
    remoteBtn.disabled = busy || !currentConflict?.hasRemoteBackup;
  };
  const setBusy = (value: boolean): void => {
    busy = value;
    syncButtons();
  };
  const resetFields = (): void => {
    pendingFile = null;
    passwordField.hidden = true;
    passwordInput.value = '';
    remoteBtn.textContent = 'Restore Drive backup';
    clearError();
    setBusy(false);
  };

  const finish = (choice: DriveConflictChoice): void => {
    const resolve = resolver;
    resolver = null;
    currentConflict = null;
    resetFields();
    if (dialog.open) dialog.close();
    document.body.classList.toggle(
      'modal-open',
      Boolean(document.querySelector('dialog[open]')) ||
        Boolean(document.querySelector('#backups-overlay:not([hidden])')),
    );
    resolve?.(choice);
  };

  const formatModified = (value?: string): string => {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  };

  const applyRestoredFile = async (
    imported: ImportedBackup,
    file: Awaited<ReturnType<typeof restoreDriveBackupBytes>>,
  ): Promise<void> => {
    let currentReceipts: ReceiptRecord[] = [];
    try {
      currentReceipts = (await readDatabaseSnapshot()).receipts;
    } catch {
      /* still allow restore without receipt timestamps */
    }
    const confirmation = buildRestorePrompt(ctx.data, currentReceipts, imported, {
      fromDrive: true,
      modifiedTime: file.modifiedTime,
    });
    if (
      confirmation &&
      !(await confirmAction({
        title: 'Restore Drive backup?',
        message: confirmation,
        eyebrow: 'Google Drive backup',
        confirmLabel: 'Restore backup',
        danger: true,
        icon: icons.cloudDownload,
      }))
    ) {
      return;
    }
    if (!(await ctx.replaceData(imported.data, imported.receipts))) {
      showError('Could not replace this device’s data with the Drive backup.');
      return;
    }
    adoptRemoteBackupBaseline(file);
    clearPendingAutoBackup();
    ctx.render();
    finish('remote');
  };

  const restoreDriveChoice = async (): Promise<void> => {
    if (busy || !currentConflict?.hasRemoteBackup) return;
    clearError();
    setBusy(true);
    try {
      let file = pendingFile;
      if (!file) {
        file = await restoreDriveBackupBytes({ adoptBaseline: false });
        pendingFile = file;
      }
      let imported: ImportedBackup | null = null;
      if (await backupNeedsPassword(file.bytes, file.filename)) {
        if (passwordField.hidden) {
          imported = await tryParseEncryptedBackupWithPassword(
            file.bytes,
            file.filename,
            ctx.data.settings.pdfPassword,
          );
          if (!imported) {
            passwordField.hidden = false;
            remoteBtn.textContent = 'Unlock & restore';
            message.textContent =
              'Enter the encryption password for the Google Drive backup to restore it.';
            requestAnimationFrame(() => passwordInput.focus());
            return;
          }
        } else {
          if (passwordInput.value.trim() === '') {
            showError('Enter the encryption password for the Google Drive backup.');
            passwordInput.focus();
            return;
          }
          imported = await tryParseEncryptedBackupWithPassword(
            file.bytes,
            file.filename,
            passwordInput.value,
          );
          if (!imported) {
            showError('That encryption password could not unlock the backup.');
            passwordInput.focus();
            passwordInput.select();
            return;
          }
        }
      } else {
        imported = await parseBackupFile(file.bytes, file.filename);
      }
      if (!imported) {
        showError('Could not read the Google Drive backup.');
        return;
      }
      await applyRestoredFile(imported, file);
    } catch (error) {
      showError(
        error instanceof Error ? error.message : 'Could not restore the Google Drive backup.',
      );
    } finally {
      if (resolver) setBusy(false);
    }
  };

  const autoRestoreBackup = async (
    file: Awaited<ReturnType<typeof restoreDriveBackupBytes>>,
  ): Promise<boolean> => {
    try {
      let imported: ImportedBackup | null = null;
      if (await backupNeedsPassword(file.bytes, file.filename)) {
        imported = await tryParseEncryptedBackupWithPassword(
          file.bytes,
          file.filename,
          ctx.data.settings.pdfPassword,
        );
      } else {
        imported = await parseBackupFile(file.bytes, file.filename);
      }
      if (!imported || getDriveState().pending || isCrossDeviceLocked()) return false;
      if (!(await ctx.replaceData(imported.data, imported.receipts))) return false;
      ctx.render();
      return true;
    } catch {
      return false;
    }
  };

  const showConflictDialog = (info: DriveConflictInfo): Promise<DriveConflictChoice> =>
    new Promise((resolve) => {
      if (resolver) {
        const previous = resolver;
        resolver = null;
        previous('cancel');
      }
      currentConflict = info;
      resolver = resolve;
      resetFields();
      const when = formatModified(info.remoteModified);
      message.textContent = info.hasRemoteBackup
        ? `The Google Drive backup was changed by another device${when ? ` at ${when}` : ''}. Automatic backups are paused so this device does not overwrite it. Choose which copy to keep. You can export a local backup from Backups & data first if you want a copy before deciding.`
        : 'The Google Drive backup was removed or changed by another device. Automatic backups are paused so this device does not overwrite that change. Overwrite Drive only if your local copy is the one you want to keep.';
      syncButtons();
      if (!dialog.open) {
        dialog.showModal();
        document.body.classList.add('modal-open');
      }
      requestAnimationFrame(() => cancelBtn.focus());
    });

  passwordInput.addEventListener('input', clearError);
  cancelBtn.addEventListener('click', () => finish('cancel'));
  localBtn.addEventListener('click', () => finish('local'));
  remoteBtn.addEventListener('click', () => {
    void restoreDriveChoice();
  });
  dialog.addEventListener('click', (event) => {
    if (isDialogBackdropClick(dialog, event)) finish('cancel');
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    finish('cancel');
  });
  dialog.addEventListener('close', () => {
    document.body.classList.toggle(
      'modal-open',
      Boolean(document.querySelector('dialog[open]')) ||
        Boolean(document.querySelector('#backups-overlay:not([hidden])')),
    );
    if (resolver) finish('cancel');
  });

  setDriveConflictHandler(showConflictDialog);
  setDriveAutoRestoreHandler(autoRestoreBackup);
}

function activateRegularModeFromLocal(): void {
  if (!offlineMode || tutorialMode) return;
  offlineMode = false;
  document.body.classList.remove('offline-mode');
  const localOnlyBtn = appEl.querySelector<HTMLButtonElement>('#offline-mode-btn');
  if (localOnlyBtn) {
    localOnlyBtn.outerHTML = `<button type="button" class="backup-status-btn" id="backup-status-btn" data-tone="idle" title="Backup status" aria-label="Backup status. Open backup settings."><span class="backup-status-icon" aria-hidden="true"></span></button>`;
  }
  if (!appEl.querySelector('#drive-conflict-dialog')) {
    appEl.insertAdjacentHTML('beforeend', driveConflictDialogHtml());
  }
  initBackupStatusButton(appEl);
  initDriveConflictDialog();
  void initDriveBackup();
  void acquireCrossDeviceAccess();
  showConnectionStatus('Connected to Google Drive');
}

window.addEventListener('vsr-local-drive-connected', () => {
  activateRegularModeFromLocal();
});

function buildShell(): void {
  const topbarControls = getTopbarControls({
    tutorial: tutorialMode,
    offline: offlineMode,
    updateAvailable: false,
  });
  appEl.innerHTML = `
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand">
          <img class="brand-mark" src="./favicon.svg" alt="" aria-hidden="true">
          <span class="brand-copy">
            <span class="brand-name">${esc(APP_NAME)}${APP_RELEASE.endsWith('-beta') ? '<sup class="brand-beta">beta</sup>' : ''}</span>
          </span>
        </div>
        <div class="topbar-right">
          <nav class="tabs" role="tablist" aria-label="Sections">
            ${TABS.map(
              (tab) =>
                `<button type="button" class="tab" role="tab" data-tab="${tab}" aria-controls="view">${TAB_ICONS[tab]}<span>${TAB_LABELS[tab]}</span></button>`,
            ).join('')}
          </nav>
          ${
            topbarControls.modeControl === 'tutorial-exit'
              ? `<button type="button" class="tutorial-exit-fab" id="tutorial-exit-fab">Exit trial mode</button>`
              : topbarControls.modeControl === 'local-only'
                ? `<button type="button" class="offline-mode-btn" id="offline-mode-btn" aria-haspopup="dialog" aria-controls="backups-overlay" title="Local only — automatic backups are off">Local only</button>`
                : `<button type="button" class="backup-status-btn" id="backup-status-btn" data-tone="idle" title="Backup status" aria-label="Backup status. Open backup settings."><span class="backup-status-icon" aria-hidden="true"></span></button>`
          }
          ${
            topbarControls.updatesEnabled
              ? `<button type="button" class="backup-status-btn app-update-btn" id="app-update-btn" hidden title="App Update — click to install" aria-label="App update available. Update now."><span class="backup-status-icon" aria-hidden="true">${icons.download}</span><span class="app-update-label">Update available</span></button>`
              : ''
          }
          <button type="button" class="site-link" id="site-about-btn" aria-haspopup="dialog" aria-controls="about-dialog" aria-label="About" title="About">
            ${icons.siteMark}
          </button>
        </div>
      </div>
    </header>
    <div class="offline-banner app-error-banner" id="app-error-banner" role="alert" tabindex="-1" hidden>
      <span id="app-error-banner-text"></span>
      <button type="button" class="btn ghost small" id="app-error-dismiss-btn">Dismiss</button>
      <span class="app-notice-timer" id="app-notice-timer" aria-hidden="true" hidden></span>
    </div>
    <div class="connection-status" id="connection-status" role="status" aria-live="polite" hidden>
      <span id="connection-status-text"></span>
      <span class="connection-status-progress" aria-hidden="true"></span>
    </div>
    ${
      tutorialMode
        ? `<div class="tutorial-banner" id="tutorial-banner" role="status">
             <span>Tutorial mode · Sample data — nothing is saved or backed up.</span>
           </div>`
        : ''
    }
    <main class="main" id="view" role="tabpanel" tabindex="-1"></main>
    ${aboutDialogHtml()}
    ${tutorialMode ? '' : backupOverlayHtml()}
    ${tutorialMode || offlineMode ? '' : driveConflictDialogHtml()}
  `;
  viewEl = appEl.querySelector<HTMLElement>('#view')!;
  appEl.querySelector<HTMLButtonElement>('#app-error-dismiss-btn')?.addEventListener('click', () => {
    const banner = appEl.querySelector<HTMLDivElement>('#app-error-banner');
    const timer = appEl.querySelector<HTMLSpanElement>('#app-notice-timer');
    if (appNoticeTimer !== undefined) window.clearTimeout(appNoticeTimer);
    appNoticeTimer = undefined;
    if (timer) {
      timer.hidden = true;
      timer.classList.remove('is-running');
    }
    if (banner) banner.hidden = true;
  });
  initTutorialExitFab();

  appEl.querySelectorAll<HTMLButtonElement>('.tab').forEach((button) => {
    button.addEventListener('click', () => {
      const tab = button.dataset.tab;
      if (tab && isTab(tab)) navigate(tab);
    });
  });

  initAboutDialog(appEl);
  if (!tutorialMode) {
    const backupsOverlay = initBackupOverlay(appEl, ctx);
    openBackupsOverlay = backupsOverlay.open;
    appEl
      .querySelector<HTMLButtonElement>('#offline-mode-btn')
      ?.addEventListener('click', () => backupsOverlay.open());
  }
  if (!tutorialMode && !offlineMode) {
    initBackupStatusButton(appEl);
    initDriveConflictDialog();
  }

  // Left/right arrows move between tabs when a tab has focus.
  appEl.querySelector<HTMLElement>('.tabs')!.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const target = event.target as HTMLElement;
    if (!target.classList.contains('tab')) return;
    event.preventDefault();
    const active = tabFromHash() ?? defaultTab();
    const index = TABS.indexOf(active);
    const next = TABS[(index + (event.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
    navigate(next);
    appEl.querySelector<HTMLButtonElement>(`.tab[data-tab="${next}"]`)?.focus();
  });

  shellBuilt = true;
}

function navigate(tab: Tab): void {
  const hash = `#${tab}`;
  if (location.hash === hash) render();
  else location.hash = tab;
}

const ctx: AppContext = {
  get data() {
    return data;
  },
  ui,
  async save() {
    applyTheme(data.settings.theme);
    if (tutorialMode) return true;
    if (isCrossDeviceLocked()) return false;
    try {
      await saveAppData(data);
      scheduleAutoBackup();
      return true;
    } catch (error) {
      console.error(error);
      showAppError('Could not save to the local database. Its storage may be full or blocked.');
      return false;
    }
  },
  async replaceData(next: AppData, receipts: ReceiptRecord[]) {
    const normalized = normalizeData(next);
    if (tutorialMode) {
      data = normalized;
      applyTheme(data.settings.theme);
      const today = todayISO();
      ui.dailyDate = today;
      ui.weeklyWeekStart = startOfWeek(today, data.settings.weekStartsOn);
      return true;
    }
    if (isCrossDeviceLocked()) return false;
    try {
      await replaceDatabaseData(normalized, receipts);
      const expired = collectExpiredAttachmentIds(normalized);
      if (expired.length > 0) await deleteReceipts(expired);
    } catch (error) {
      console.error(error);
      showAppError('Could not write to the local database. Its storage may be full or blocked.');
      return false;
    }
    data = normalized;
    applyTheme(data.settings.theme);
    const today = todayISO();
    ui.dailyDate = today;
    ui.weeklyWeekStart = startOfWeek(today, data.settings.weekStartsOn);
    return true;
  },
  navigate,
  render,
};

function render(): void {
  if (!shellBuilt) buildShell();

  let tab = tabFromHash();
  if (tab === null) {
    tab = defaultTab();
    history.replaceState(null, '', `#${tab}`);
  }

  appEl.querySelectorAll<HTMLButtonElement>('.tab').forEach((button) => {
    const active = button.dataset.tab === tab;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  });
  document.title = TAB_TITLES[tab];

  if (tab === 'daily') renderDaily(viewEl, ctx);
  else if (tab === 'weekly') renderWeekly(viewEl, ctx);
  else if (tab === 'preview') renderPreview(viewEl, ctx);
  else renderSettings(viewEl, ctx);

  if (lastRenderedTab !== tab) {
    window.scrollTo(0, 0);
    lastRenderedTab = tab;
  }
}

/** Remove receipt photos that are no longer referenced (e.g. after an interrupted upload). */
async function cleanupOrphanReceipts(): Promise<void> {
  try {
    const referenced = collectReceiptIds(data);
    const stored = await getAllReceipts();
    const orphans = stored.filter((receipt) => !referenced.has(receipt.id)).map((receipt) => receipt.id);
    if (orphans.length > 0) await deleteReceipts(orphans);
  } catch (error) {
    console.warn('Receipt cleanup skipped:', error);
  }
}

/** Delete stored images attached to entries 14 weeks or older; references stay as placeholders. */
async function cleanupExpiredAttachments(): Promise<void> {
  try {
    const expired = collectExpiredAttachmentIds(data);
    if (expired.length > 0) await deleteReceipts(expired);
  } catch (error) {
    console.warn('Expired attachment cleanup skipped:', error);
  }
}

function clearConnectionStatusTimer(): void {
  if (connectionStatusTimer !== undefined) window.clearTimeout(connectionStatusTimer);
  connectionStatusTimer = undefined;
}

function showConnectionOffline(message: string): void {
  const banner = document.querySelector<HTMLDivElement>('#connection-status');
  const text = document.querySelector<HTMLSpanElement>('#connection-status-text');
  const progress = document.querySelector<HTMLSpanElement>('.connection-status-progress');
  if (!banner || !text || !progress) return;
  clearConnectionStatusTimer();
  offlineConnectionMessage = message;
  text.textContent = message;
  banner.dataset.state = 'offline';
  banner.hidden = false;
  progress.style.animation = 'none';
  void progress.offsetWidth;
  progress.style.animation = '';
}

function showConnectionStatus(message: string, preserveOffline = false): void {
  const banner = document.querySelector<HTMLDivElement>('#connection-status');
  const text = document.querySelector<HTMLSpanElement>('#connection-status-text');
  const progress = document.querySelector<HTMLSpanElement>('.connection-status-progress');
  if (!banner || !text || !progress) return;
  clearConnectionStatusTimer();
  if (!preserveOffline) offlineConnectionMessage = null;
  text.textContent = message;
  banner.dataset.state = 'reconnected';
  banner.hidden = false;
  progress.style.animation = 'none';
  void progress.offsetWidth;
  progress.style.animation = '';
  connectionStatusTimer = window.setTimeout(() => {
    connectionStatusTimer = undefined;
    if (offlineConnectionMessage) showConnectionOffline(offlineConnectionMessage);
    else banner.hidden = true;
  }, 2000);
}

function showConnectionReconnected(): void {
  showConnectionStatus('Reconnected');
}

function showSettingsSavedStatus(): void {
  showConnectionStatus('Changes saved', true);
}

window.addEventListener('hashchange', () => {
  if (booted) render();
});

window.addEventListener('offline', () => {
  if (!booted || offlineMode || !hasKnownDriveConnection()) return;
  showConnectionOffline(
    'Offline — changes are saved on this device and will sync when reconnected.',
  );
});

window.addEventListener('online', () => {
  if (!booted || offlineMode || !hasKnownDriveConnection()) return;
  void verifyDriveAccess().then(async (status) => {
    if (status === 'connected') {
      markDriveConnected();
      showConnectionReconnected();
      if (await ensureActiveCrossDeviceLease()) await refreshDriveBackupInfo();
    } else if (status === 'disconnected') {
      showConnectionOffline('Google Drive sign-in needed — reconnect to resume backups.');
    }
  });
});

async function bootstrap(): Promise<void> {
  if (tutorialMode) {
    const { createTutorialData } = await import('./tutorial');
    data = createTutorialData();
    const today = todayISO();
    ui.dailyDate = today;
    ui.weeklyWeekStart = startOfWeek(today, data.settings.weekStartsOn);
    applyTheme(data.settings.theme);
    watchSystemTheme(() => data.settings.theme);
    booted = true;
    document.body.classList.add('tutorial-mode');
    render();
    startupOnboarding();
    return;
  }
  let localSetupEntry = false;
  if (offlineMode) {
    const currentUrl = new URL(window.location.href);
    if (currentUrl.searchParams.get('local') === '1') {
      localSetupEntry = true;
      currentUrl.searchParams.delete('local');
      window.history.replaceState(
        null,
        '',
        `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`,
      );
    }
    document.body.classList.add('offline-mode');
  }
  let showConnectionOfflineBanner = false;
  if (!offlineMode) {
    const driveConnection = await verifyDriveAccess();
    const allowOffline = driveConnection === 'unavailable' && hasKnownDriveConnection();
    if (driveConnection !== 'connected' && !allowOffline) {
      window.location.replace(new URL('./connect.html', window.location.href).toString());
      return;
    }
    if (driveConnection === 'connected') {
      markDriveConnected();
      await acquireCrossDeviceAccess();
    }
    showConnectionOfflineBanner = driveConnection === 'unavailable';
  }
  let loadErrorMessage = '';
  try {
    const loaded = await loadDatabaseData();
    data = loaded.data;
    const today = todayISO();
    ui.dailyDate = today;
    ui.weeklyWeekStart = startOfWeek(today, data.settings.weekStartsOn);
  } catch (error) {
    console.error(error);
    loadErrorMessage = 'Could not open the local database. Your data cannot be loaded or saved.';
  }
  if (offlineMode && !localSetupEntry && shouldShowSetupWizard(data.settings)) {
    clearOfflineMode();
    window.location.replace(new URL('./connect.html?choose=1', window.location.href).toString());
    return;
  }
  applyTheme(data.settings.theme);
  watchSystemTheme(() => data.settings.theme);
  if (!loadErrorMessage) await cleanupExpiredAttachments();
  booted = true;
  render();
  if (loadErrorMessage) showAppError(loadErrorMessage);
  if (showConnectionOfflineBanner) {
    showConnectionOffline(
      'Offline — changes are saved on this device and will sync when reconnected.',
    );
  }
  startupOnboarding();
  if (!offlineMode) void initDriveBackup();
  void cleanupOrphanReceipts();
  void initAppUpdateHandler();
}

function showInstanceBlockedOverlay(): HTMLElement {
  let overlay = document.querySelector<HTMLElement>('#instance-blocked-overlay');
  if (overlay) return overlay;
  overlay = document.createElement('div');
  overlay.id = 'instance-blocked-overlay';
  overlay.className = 'instance-blocked-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'instance-blocked-title');
  overlay.innerHTML = `
    <section class="instance-blocked-card">
      <h1 id="instance-blocked-title">Already open in another tab</h1>
      <p>Vik’s Store Report is open in another tab or window on this device. Close it to continue here.</p>
      <p class="instance-blocked-hint">This tab will open automatically when the other one closes.</p>
    </section>
  `;
  document.body.appendChild(overlay);
  return overlay;
}

async function startApp(): Promise<void> {
  showPendingUpdateAnimation();
  const holder: { overlay: HTMLElement | null } = { overlay: null };
  await acquireInstanceLock(() => {
    holder.overlay = showInstanceBlockedOverlay();
  });
  holder.overlay?.remove();
  await bootstrap();
}

void startApp();
