import type { AppContext } from './app';
import { todayISO } from './dates';
import { esc, guardDialogBackdrop, isDialogBackdropClick } from './dom';
import { icons } from './icons';
import {
  backupNeedsPassword,
  buildBackupArchive,
  parseBackupFile,
  tryParseEncryptedBackupWithPassword,
  type ImportedBackup,
} from './backup';
import { readDatabaseSnapshot } from './database';
import {
  hideDriveProgress,
  setDriveProgressContent,
  showDriveProgress,
  showDriveProgressDone,
} from './drive-progress';
import {
  backupToDriveNow,
  clearDriveBackupStateAfterDelete,
  clearPendingAutoBackup,
  connectDriveBackup,
  disconnectDriveBackup,
  getDriveState,
  refreshDriveBackupInfo,
  restoreDriveBackupBytes,
  scheduleAutoBackup,
} from './drive-backup';
import { DRIVE_BACKUP_FOLDER } from './drive-config';
import {
  deleteGoogleDriveBackups,
  hasKnownDriveConnection,
  startGoogleDriveAuthRedirect,
  type DrivePresence,
} from './google-drive';
import { clearOfflineMode, isOfflineMode } from './offline-mode';
import { saveBinaryFile } from './platform';
import { countWeeklyReports, emptyData, normalizeData } from './store';
import type { AppData } from './types';

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function describeData(data: AppData, imageCount: number): string {
  return `${pluralize(Object.keys(data.entries).length, 'daily summary', 'daily summaries')}, ${pluralize(countWeeklyReports(data), 'weekly report', 'weekly reports')} and ${pluralize(imageCount, 'receipt image', 'receipt images')}`;
}

export interface RestoreConfirmationSource {
  filename?: string;
  fromDrive?: boolean;
  modifiedTime?: string;
}

export function buildRestoreConfirmation(
  currentData: AppData,
  currentImageCount: number,
  imported: ImportedBackup,
  source: RestoreConfirmationSource,
): string {
  const currentCounts = describeData(currentData, currentImageCount);
  const backupCounts = describeData(imported.data, imported.receipts.length);
  if (source.fromDrive) {
    const date = source.modifiedTime ? new Date(source.modifiedTime) : null;
    const when =
      date && !Number.isNaN(date.getTime())
        ? date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
        : '';
    const heading = when
      ? `Restore Google Drive backup from ${when}?`
      : 'Restore the latest Google Drive backup?';
    return `${heading}\n\nThis will replace ${currentCounts} on this device with the backup’s ${backupCounts}.\n\nYour current daily summaries, refunds, receipt photos, weekly report notes and settings will be overwritten.`;
  }
  const label = source.filename ? ` “${source.filename}”` : '';
  return `Replace all current data and images with the backup${label}?\n\nThis will replace ${currentCounts} on this device with the backup’s ${backupCounts}.\n\nYour current daily summaries, refunds, receipt photos, weekly report notes and settings will be overwritten.`;
}

export function drivePresenceMessage(presence: DrivePresence | null | undefined): string {
  const other = presence?.otherDevices ?? 0;
  if (other <= 0) return '';
  const devices = pluralize(other, 'other device', 'other devices');
  return `This Google account is also signed in on ${devices}. Only one device can be active at a time.`;
}

function hasLocalContentData(data: AppData): boolean {
  return (
    Object.keys(data.entries).length > 0 ||
    countWeeklyReports(data) > 0 ||
    data.settings.storeName.trim() !== '' ||
    data.settings.managerName.trim() !== '' ||
    data.settings.pdfPassword.trim() !== ''
  );
}

function canClearData(ctx: AppContext, offlineMode: boolean): boolean {
  return (
    hasLocalContentData(ctx.data) ||
    (!offlineMode && (getDriveState().connected === true || hasKnownDriveConnection()))
  );
}

function backupOverlayContentHtml(ctx: AppContext): string {
  const { data } = ctx;
  const offlineMode = isOfflineMode();
  const settings = data.settings;
  const entries = Object.values(data.entries);
  const entryCount = entries.length;
  const weeklyReportCount = countWeeklyReports(data);
  const canClearDataNow = canClearData(ctx, offlineMode);
  const refundCount = entries.reduce((sum, entry) => sum + entry.refunds.length, 0);
  const hasSavedPassword = settings.pdfPassword.trim().length > 0;

  return `
    <section class="card data-card backups-card" aria-label="Backups and data">
      <div class="card-head with-icon">
        <span class="icon-tile" aria-hidden="true">${icons.cloud}</span>
        <div>
          <h2 id="backups-overlay-title">Backups &amp; data</h2>
          <p class="muted">${offlineMode ? 'Stored only on this device. Automatic backups are off.' : 'Stored on this device and automatically backed up to your Google Drive.'}</p>
        </div>
      </div>

      <p class="hint">You have <strong>${entryCount}</strong> ${entryCount === 1 ? 'day' : 'days'}, <strong>${weeklyReportCount}</strong> ${weeklyReportCount === 1 ? 'week' : 'weeks'} and <strong>${refundCount}</strong> ${refundCount === 1 ? 'event' : 'events'} logged. Backups are encrypted with your encryption password.</p>

      <p class="form-error backup-action-error" id="backup-action-error" role="alert" hidden></p>

      <div id="drive-card" class="backup-block" aria-label="Google Drive backups"></div>

      <details class="advanced-settings backup-advanced">
        <summary>
          <span class="advanced-summary-copy">
            <span class="advanced-summary-title">Advanced</span>
          </span>
          <span class="advanced-chevron" aria-hidden="true">${icons.chevronDown}</span>
        </summary>
        <div class="advanced-settings-body">
          <div class="backup-block backup-encryption-block">
            <h3>Encryption password</h3>
            <div class="encryption-update-row">
              <div class="field">
                <label class="sr-only" for="s-password">Encryption password</label>
                <div class="password-wrap">
                  <input class="input" id="s-password" name="pdfPassword" type="password" maxlength="256" autocomplete="new-password" spellcheck="false" autocapitalize="off" placeholder="${hasSavedPassword ? 'New encryption password' : 'Encryption password'}" value="${esc(settings.pdfPassword)}">
                  <button type="button" class="password-toggle" id="toggle-password" aria-label="Show encryption password" aria-pressed="false">Show</button>
                </div>
              </div>
              <button type="button" class="btn ghost small" id="update-password-btn">Update</button>
            </div>
            <p class="form-error" id="password-update-error" role="alert" hidden></p>
            <p class="hint">Changing your encryption password only affects future backups and PDFs. Previous backups and updates retain the previous password.</p>
          </div>
          <div class="backup-block backup-file-block">
            <h3>Backup file</h3>
            <p class="backup-block-hint">Save a backup file on this device or restore one from a file.</p>
            <div class="backup-actions">
              <div class="backup-action">
                <button type="button" class="btn ghost" id="export-btn" aria-describedby="backup-export-hint" title="${hasSavedPassword ? 'Encrypted with your saved encryption password' : 'Set an encryption password when exporting'}">${icons.download}<span>Export backup</span></button>
                <p class="backup-action-hint">Download an encrypted copy of all your data to this device.</p>
              </div>
              <div class="backup-action">
                <button type="button" class="btn ghost" id="import-btn">${icons.upload}<span>Import backup</span></button>
                <p class="backup-action-hint">Restore data from a backup file stored on this device.</p>
              </div>
            </div>
            <input type="file" id="import-file" class="sr-only" accept=".zip,.json,application/zip,application/json" tabindex="-1" aria-hidden="true">
            <p class="hint backup-export-hint" id="backup-export-hint">${hasSavedPassword ? 'Backups are locked with your saved encryption password.' : 'You’ll be prompted to set an encryption password when exporting a backup.'}</p>
          </div>
          <div class="backup-block backup-block-danger">
            <h3>Delete everything</h3>
            <p class="backup-block-hint">${offlineMode ? 'Deletes all data on this device. Automatic backups are off. This cannot be undone.' : 'Deletes all data on this device and every backup in your Google Drive. This cannot be undone.'}</p>
            <button type="button" class="btn danger" id="clear-btn"${canClearDataNow ? '' : ' disabled aria-describedby="clear-disabled-hint"'} title="${canClearDataNow ? 'Delete all data' : 'Nothing to clear yet'}">${icons.trash}<span>Delete all data</span></button>
            <p class="hint" id="clear-disabled-hint"${canClearDataNow ? ' hidden' : ''}>Delete all data becomes available once you have saved settings or logged a daily summary or weekly report.</p>
          </div>
        </div>
      </details>
    </section>

    <footer class="legal-footer">
      <a href="./privacy.html">Privacy Policy</a>
      <span aria-hidden="true">·</span>
      <a href="./terms.html">Terms of Service</a>
    </footer>

    <dialog class="backup-dialog" id="import-password-dialog" aria-labelledby="import-password-title">
      <form class="backup-dialog-card" id="import-password-form" novalidate>
        <div class="backup-dialog-head">
          <div>
            <p class="eyebrow">Encrypted backup</p>
            <h2 id="import-password-title">Unlock backup</h2>
          </div>
          <button type="button" class="icon-btn" id="import-password-close" aria-label="Cancel import">${icons.x}</button>
        </div>
        <p class="muted">Enter the encryption password that was set when this backup was exported.</p>
        <div class="field">
          <label for="import-password">Encryption password</label>
          <input class="input" id="import-password" type="password" maxlength="256" autocomplete="off" spellcheck="false" autocapitalize="off">
        </div>
        <p class="form-error" id="import-password-error" role="alert" hidden></p>
        <div class="backup-dialog-actions">
          <button type="button" class="btn ghost" id="import-password-cancel">Cancel</button>
          <button type="submit" class="btn primary" id="import-password-submit">Unlock backup</button>
        </div>
      </form>
    </dialog>

    <dialog class="backup-dialog" id="export-password-dialog" aria-labelledby="export-password-title">
      <form class="backup-dialog-card" id="export-password-form" novalidate>
        <div class="backup-dialog-head">
          <div>
            <p class="eyebrow">Encrypted backup</p>
            <h2 id="export-password-title">Set an encryption password</h2>
          </div>
          <button type="button" class="icon-btn" id="export-password-close" aria-label="Cancel export" title="Cancel">${icons.x}</button>
        </div>
        <p class="muted">Backups are encrypted with your encryption password. Set one now to export this backup. It will be saved for future backups and PDF protection.</p>
        <div class="field">
          <label for="export-password">Encryption password</label>
          <input class="input" id="export-password" type="password" maxlength="256" autocomplete="new-password" spellcheck="false" autocapitalize="off">
        </div>
        <p class="form-error" id="export-password-error" role="alert" hidden></p>
        <div class="backup-dialog-actions">
          <button type="button" class="btn ghost" id="export-password-cancel">Cancel</button>
          <button type="submit" class="btn primary" id="export-password-submit" disabled>Set encryption password &amp; export</button>
        </div>
      </form>
    </dialog>

    <dialog class="backup-dialog" id="password-confirm-dialog" aria-labelledby="password-confirm-title">
      <form class="backup-dialog-card" id="password-confirm-form" novalidate>
        <div class="backup-dialog-head">
          <div>
            <p class="eyebrow">Confirm change</p>
            <h2 id="password-confirm-title">Update encryption password?</h2>
          </div>
          <button type="button" class="icon-btn" id="password-confirm-close" aria-label="Cancel password update" title="Cancel">${icons.x}</button>
        </div>
        <p class="muted">Future backups and PDFs will use the new password. Previous backups and updates retain the previous password.</p>
        <div class="backup-dialog-actions">
          <button type="button" class="btn ghost" id="password-confirm-cancel">Cancel</button>
          <button type="submit" class="btn primary" id="password-confirm-submit">Update password</button>
        </div>
      </form>
    </dialog>

    <dialog class="backup-dialog" id="clear-dialog" aria-labelledby="clear-dialog-title">
      <form class="backup-dialog-card" id="clear-form" novalidate>
        <div class="backup-dialog-head">
          <div>
            <p class="eyebrow">Danger zone</p>
            <h2 id="clear-dialog-title">Delete all data?</h2>
          </div>
          <button type="button" class="icon-btn" id="clear-close" aria-label="Cancel clearing data" title="Cancel">${icons.x}</button>
        </div>
        <p class="muted">${offlineMode ? 'Delete every daily summary, receipt photo, attached image, weekly report note and all settings from this device? Automatic backups are off. This can’t be undone. Export a backup first if you might need it.' : 'Delete every daily summary, receipt photo, attached image, weekly report note and all settings from the database, and remove the app’s backups from your Google Drive? This can’t be undone. Export a backup first if you might need it.'}</p>
        <div class="field" id="clear-password-field" hidden>
          <label for="clear-password">Enter your encryption password to confirm</label>
          <input class="input" id="clear-password" type="password" maxlength="256" autocomplete="current-password" spellcheck="false" autocapitalize="off">
        </div>
        <p class="form-error" id="clear-error" role="alert" hidden></p>
        <div class="backup-dialog-actions">
          <button type="button" class="btn ghost" id="clear-local-only" hidden>Delete local data only</button>
          <button type="button" class="btn ghost" id="clear-cancel">Cancel</button>
          <button type="submit" class="btn danger" id="clear-confirm">Delete all data</button>
        </div>
      </form>
    </dialog>
`;
}

export function backupOverlayHtml(): string {
  return `<div class="backups-overlay" id="backups-overlay" role="dialog" aria-modal="true" aria-labelledby="backups-overlay-title" hidden>
    <div class="backups-overlay-panel">
      <button type="button" class="icon-btn backups-overlay-close" id="backups-overlay-close" aria-label="Close backups and data" title="Close">${icons.x}</button>
      <div class="backups-overlay-content" id="backups-overlay-content"></div>
    </div>
  </div>`;
}

function initBackupOverlayContent(
  ctx: AppContext,
  root: HTMLElement,
  refresh: () => void,
  syncModalOpen: () => void,
): () => void {
  const offlineMode = isOfflineMode();
  const hasLocalContent = (): boolean => hasLocalContentData(ctx.data);
  const computeCanClearData = (): boolean => canClearData(ctx, offlineMode);
  const passwordInput = root.querySelector<HTMLInputElement>('#s-password')!;
  const passwordToggleBtn = root.querySelector<HTMLButtonElement>('#toggle-password')!;
  const passwordUpdateError = root.querySelector<HTMLParagraphElement>('#password-update-error')!;
  const updatePasswordBtn = root.querySelector<HTMLButtonElement>('#update-password-btn')!;

  const passwordConfirmDialog = root.querySelector<HTMLDialogElement>('#password-confirm-dialog')!;
  const passwordConfirmForm = root.querySelector<HTMLFormElement>('#password-confirm-form')!;
  const passwordConfirmClose = root.querySelector<HTMLButtonElement>('#password-confirm-close')!;
  const passwordConfirmCancel = root.querySelector<HTMLButtonElement>('#password-confirm-cancel')!;
  const passwordConfirmSubmit = root.querySelector<HTMLButtonElement>('#password-confirm-submit')!;
  guardDialogBackdrop(passwordConfirmDialog);

  let pendingPasswordUpdate: string | null = null;

  const clearPasswordUpdateError = (): void => {
    passwordUpdateError.hidden = true;
    passwordUpdateError.textContent = '';
    passwordUpdateError.removeAttribute('data-kind');
    passwordInput.closest('.field')?.classList.remove('has-error');
    passwordInput.removeAttribute('aria-invalid');
  };

  const closePasswordConfirm = (): void => {
    pendingPasswordUpdate = null;
    if (passwordConfirmDialog.open) passwordConfirmDialog.close();
  };

  const saveEncryptionPassword = async (nextPassword: string): Promise<void> => {
    clearPasswordUpdateError();
    const previousPassword = ctx.data.settings.pdfPassword;
    ctx.data.settings.pdfPassword = nextPassword;
    updatePasswordBtn.disabled = true;
    try {
      const saved = await ctx.save();
      if (!saved) {
        ctx.data.settings.pdfPassword = previousPassword;
        passwordUpdateError.textContent =
          'Could not save the encryption password. Check device storage and try again.';
        passwordUpdateError.hidden = false;
        return;
      }
      passwordInput.value = nextPassword;
      passwordInput.type = 'password';
      passwordInput.placeholder = 'New encryption password';
      passwordToggleBtn.textContent = 'Show';
      passwordToggleBtn.setAttribute('aria-label', 'Show encryption password');
      passwordToggleBtn.setAttribute('aria-pressed', 'false');
      backupExportHint.textContent = 'Backups are locked with your saved encryption password.';
      exportBtn.title = 'Encrypted with your saved encryption password';
    } finally {
      if (updatePasswordBtn.isConnected) updatePasswordBtn.disabled = false;
    }
  };

  const requestPasswordUpdate = (): void => {
    clearPasswordUpdateError();
    const nextPassword = passwordInput.value.slice(0, 256);
    if (nextPassword.trim() === '') {
      passwordUpdateError.textContent = 'Enter an encryption password to update.';
      passwordUpdateError.hidden = false;
      passwordInput.setAttribute('aria-invalid', 'true');
      passwordInput.closest('.field')?.classList.add('has-error');
      passwordInput.focus();
      return;
    }
    if (nextPassword === ctx.data.settings.pdfPassword) {
      passwordUpdateError.dataset.kind = 'info';
      passwordUpdateError.textContent = 'The encryption password is unchanged.';
      passwordUpdateError.hidden = false;
      return;
    }
    pendingPasswordUpdate = nextPassword;
    if (!passwordConfirmDialog.open) {
      passwordConfirmDialog.showModal();
      syncModalOpen();
    }
    requestAnimationFrame(() => passwordConfirmSubmit.focus());
  };

  passwordInput.addEventListener('input', clearPasswordUpdateError);

  passwordToggleBtn.addEventListener('click', () => {
    const showing = passwordInput.type === 'text';
    passwordInput.type = showing ? 'password' : 'text';
    passwordToggleBtn.textContent = showing ? 'Show' : 'Hide';
    passwordToggleBtn.setAttribute(
      'aria-label',
      showing ? 'Show encryption password' : 'Hide encryption password',
    );
    passwordToggleBtn.setAttribute('aria-pressed', String(!showing));
  });

  updatePasswordBtn.addEventListener('click', requestPasswordUpdate);

  passwordInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    requestPasswordUpdate();
  });

  passwordConfirmClose.addEventListener('click', closePasswordConfirm);
  passwordConfirmCancel.addEventListener('click', closePasswordConfirm);
  passwordConfirmDialog.addEventListener('click', (event) => {
    if (isDialogBackdropClick(passwordConfirmDialog, event)) closePasswordConfirm();
  });
  passwordConfirmDialog.addEventListener('cancel', (event) => {
    if (event.target !== passwordConfirmDialog) return;
    event.preventDefault();
    closePasswordConfirm();
  });
  passwordConfirmDialog.addEventListener('close', () => {
    pendingPasswordUpdate = null;
    syncModalOpen();
  });
  passwordConfirmForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const nextPassword = pendingPasswordUpdate;
    closePasswordConfirm();
    if (nextPassword) void saveEncryptionPassword(nextPassword);
  });

  const exportBtn = root.querySelector<HTMLButtonElement>('#export-btn')!;
  const importBtn = root.querySelector<HTMLButtonElement>('#import-btn')!;
  const importFile = root.querySelector<HTMLInputElement>('#import-file')!;
  const clearBtn = root.querySelector<HTMLButtonElement>('#clear-btn')!;
  const clearDisabledHint = root.querySelector<HTMLParagraphElement>('#clear-disabled-hint')!;
  const syncClearAvailability = (): void => {
    const available = computeCanClearData();
    clearBtn.disabled = !available;
    clearBtn.title = available ? 'Delete all data' : 'Nothing to clear yet';
    if (available) clearBtn.removeAttribute('aria-describedby');
    else clearBtn.setAttribute('aria-describedby', 'clear-disabled-hint');
    clearDisabledHint.hidden = available;
  };
  const importDialog = root.querySelector<HTMLDialogElement>('#import-password-dialog')!;
  const importForm = root.querySelector<HTMLFormElement>('#import-password-form')!;
  const importPasswordInput = root.querySelector<HTMLInputElement>('#import-password')!;
  const importPasswordError = root.querySelector<HTMLParagraphElement>('#import-password-error')!;
  const importPasswordSubmit = root.querySelector<HTMLButtonElement>('#import-password-submit')!;
  const importPasswordClose = root.querySelector<HTMLButtonElement>('#import-password-close')!;
  const importPasswordCancel = root.querySelector<HTMLButtonElement>('#import-password-cancel')!;
  const clearDialog = root.querySelector<HTMLDialogElement>('#clear-dialog')!;
  const clearForm = root.querySelector<HTMLFormElement>('#clear-form')!;
  const clearPasswordField = root.querySelector<HTMLDivElement>('#clear-password-field')!;
  const clearPasswordInput = root.querySelector<HTMLInputElement>('#clear-password')!;
  const clearError = root.querySelector<HTMLParagraphElement>('#clear-error')!;
  const clearConfirm = root.querySelector<HTMLButtonElement>('#clear-confirm')!;
  const clearLocalOnly = root.querySelector<HTMLButtonElement>('#clear-local-only')!;
  const clearClose = root.querySelector<HTMLButtonElement>('#clear-close')!;
  const clearCancel = root.querySelector<HTMLButtonElement>('#clear-cancel')!;
  const exportPasswordDialog = root.querySelector<HTMLDialogElement>('#export-password-dialog')!;
  const exportPasswordForm = root.querySelector<HTMLFormElement>('#export-password-form')!;
  const exportPasswordInput = root.querySelector<HTMLInputElement>('#export-password')!;
  const exportPasswordError = root.querySelector<HTMLParagraphElement>('#export-password-error')!;
  const exportPasswordSubmit = root.querySelector<HTMLButtonElement>('#export-password-submit')!;
  const exportPasswordClose = root.querySelector<HTMLButtonElement>('#export-password-close')!;
  const exportPasswordCancel = root.querySelector<HTMLButtonElement>('#export-password-cancel')!;
  const backupExportHint = root.querySelector<HTMLParagraphElement>('#backup-export-hint')!;
  const backupsCard = root.querySelector<HTMLElement>('.backups-card')!;
  const driveCard = root.querySelector<HTMLElement>('#drive-card')!;
  const backupActionError = root.querySelector<HTMLParagraphElement>('#backup-action-error')!;
  const clearBackupActionError = (): void => {
    backupActionError.hidden = true;
    backupActionError.textContent = '';
  };
  const showBackupActionError = (message: string): void => {
    backupActionError.textContent = message;
    backupActionError.hidden = false;
  };
  guardDialogBackdrop(passwordConfirmDialog);
  guardDialogBackdrop(importDialog);
  guardDialogBackdrop(clearDialog);
  guardDialogBackdrop(exportPasswordDialog);

  type PendingImport = {
    bytes: Uint8Array;
    filename: string;
    fromDrive?: boolean;
    modifiedTime?: string;
  };
  let pendingImport: PendingImport | null = null;

  const applyImportedBackup = async (
    imported: ImportedBackup,
    source: RestoreConfirmationSource,
  ): Promise<void> => {
    let currentImageCount = 0;
    try {
      currentImageCount = (await readDatabaseSnapshot()).receipts.length;
    } catch {
      /* confirmation can still show counts without the image number */
    }
    const ok = window.confirm(
      buildRestoreConfirmation(ctx.data, currentImageCount, imported, source),
    );
    if (!ok) return;
    if (await ctx.replaceData(imported.data, imported.receipts)) {
      if (source.fromDrive) clearPendingAutoBackup();
      else scheduleAutoBackup();
      await showDriveProgressDone(
        source.fromDrive ? 'Backup restored' : 'Backup imported',
        source.fromDrive
          ? 'Your data is back on this device.'
          : 'Your data has been replaced with the imported backup.',
      );
      ctx.render();
      refresh();
    } else {
      showBackupActionError('Could not replace this device’s data with that backup.');
    }
  };

  const resetImportDialog = (): void => {
    pendingImport = null;
    importPasswordInput.value = '';
    importPasswordError.hidden = true;
    importPasswordError.textContent = '';
  };

  const beginBackupImport = async (
    bytes: Uint8Array,
    filename: string,
    source?: Omit<RestoreConfirmationSource, 'filename'>,
  ): Promise<void> => {
    if (bytes.length > 200_000_000) {
      throw new Error('That file is too large to be a backup from Vik’s Store Report.');
    }
    if (await backupNeedsPassword(bytes, filename)) {
      const imported = await tryParseEncryptedBackupWithPassword(
        bytes,
        filename,
        ctx.data.settings.pdfPassword,
      );
      if (imported) {
        await applyImportedBackup(imported, { filename, ...source });
        return;
      }
      pendingImport = { bytes, filename, ...source };
      hideDriveProgress();
      importPasswordInput.value = '';
      importPasswordError.hidden = true;
      importPasswordError.textContent = '';
      importDialog.showModal();
      syncModalOpen();
      importPasswordInput.focus();
      return;
    }
    const imported = await parseBackupFile(bytes, filename);
    await applyImportedBackup(imported, { filename, ...source });
  };

  importDialog.addEventListener('close', () => {
    resetImportDialog();
    syncModalOpen();
  });
  importPasswordClose.addEventListener('click', () => importDialog.close());
  importPasswordCancel.addEventListener('click', () => importDialog.close());

  const formatDriveTime = (value?: string | null): string => {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  };

  const renderDriveCard = (): void => {
    if (!driveCard.isConnected) return;
    if (offlineMode) {
      driveCard.innerHTML = `<h3>Local only</h3>
        <p class="backup-block-hint">Automatic backups are off — data stays on this device. Export a backup file below to keep a copy, or connect Google Drive for automatic encrypted backups.</p>
        <div class="backup-actions">
          <div class="backup-action">
            <button type="button" class="btn ghost" id="drive-connect-btn">${icons.cloud}<span>Connect Google Drive</span></button>
            <p class="backup-action-hint">Turn off local-only mode and sign in with Google.</p>
          </div>
          <div class="backup-action">
            <button type="button" class="btn ghost" id="drive-leave-local-btn"><span>Leave local only</span></button>
            <p class="backup-action-hint">Return to the start screen to choose Google Drive, local only or trial mode.</p>
          </div>
        </div>`;
      return;
    }
    const state = getDriveState();
    if (state.connected === null) {
      driveCard.innerHTML = `<h3>Google Drive</h3><p class="backup-block-hint">Checking Google Drive connection…</p>`;
      return;
    }
    if (!state.connected) {
      driveCard.innerHTML = `<h3>Google Drive</h3>
        <p class="backup-block-hint">Connect your own Google Drive to back up automatically and restore your data on another device.</p>
        <div class="backup-actions">
          <div class="backup-action">
            <button type="button" class="btn ghost" id="drive-connect-btn">${icons.cloud}<span>Connect Google Drive</span></button>
            <p class="backup-action-hint">Sign in with Google to enable automatic encrypted backups.</p>
          </div>
        </div>`;
      return;
    }
    const autoTime = formatDriveTime(state.automaticModified || state.lastBackupAt);
    let statusText: string;
    if (state.conflict) {
      statusText =
        'Backup paused — the Google Drive backup changed on another device. Review the conflict before backing up or restoring.';
    } else if (ctx.data.settings.pdfPassword.trim() === '') {
      statusText = 'Set an encryption password to enable automatic backups.';
    } else if (state.pending) {
      statusText = autoTime
        ? `Last saved ${esc(autoTime)}. Backup pending — uploads about a minute after your last change.`
        : 'Backup pending — uploads about a minute after your last change.';
    } else if (autoTime) {
      statusText = `Backed up ${esc(autoTime)}.`;
    } else {
      statusText = 'Automatic backups will start after your next change.';
    }
    const presenceNote = drivePresenceMessage(state.presence);
    driveCard.innerHTML = `<h3>Google Drive</h3>
      <p class="backup-block-hint">Connected — automatic backups are saved in “${esc(DRIVE_BACKUP_FOLDER)}”. ${statusText}</p>
      ${presenceNote ? `<p class="backup-block-hint">${esc(presenceNote)}</p>` : ''}
      <div class="backup-actions">
        <div class="backup-action">
          <button type="button" class="btn ghost" id="drive-backup-btn">${icons.upload}<span>Back up now</span></button>
          <p class="backup-action-hint">Upload a fresh encrypted backup to your Google Drive immediately.</p>
        </div>
        <div class="backup-action">
          <button type="button" class="btn ghost" id="drive-restore-auto-btn">${icons.download}<span>Restore backup</span></button>
          <p class="backup-action-hint">Replace this device’s data with your latest Google Drive backup.</p>
        </div>
        <div class="backup-action">
          <button type="button" class="btn ghost" id="drive-disconnect-btn"><span>Log out</span></button>
          <p class="backup-action-hint">Log out of Google Drive and remove the local copy from this device. Your Google Drive backup stays.</p>
        </div>
      </div>`;
  };

  const onDriveState = (): void => {
    if (!driveCard.isConnected) {
      window.removeEventListener('vsr-drive-state', onDriveState);
      return;
    }
    renderDriveCard();
    syncClearAvailability();
  };
  if (!offlineMode) {
    window.addEventListener('vsr-drive-state', onDriveState);
    void refreshDriveBackupInfo();
  }
  renderDriveCard();

  driveCard.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!button) return;
    const action = button.id;
    if (action === 'drive-leave-local-btn') {
      button.disabled = true;
      clearBackupActionError();
      clearOfflineMode();
      window.location.replace('./connect.html?choose=1');
      return;
    }
    if (action === 'drive-connect-btn') {
      button.disabled = true;
      clearBackupActionError();
      if (offlineMode) {
        clearOfflineMode();
        startGoogleDriveAuthRedirect();
        return;
      }
      void (async () => {
        try {
          await connectDriveBackup();
          if (ctx.data.settings.pdfPassword.trim() !== '' && hasLocalContent()) {
            await backupToDriveNow();
          }
        } catch (error) {
          showBackupActionError(
            error instanceof Error ? error.message : 'Could not connect Google Drive.',
          );
        } finally {
          if (button.isConnected) button.disabled = false;
        }
      })();
    } else if (action === 'drive-disconnect-btn') {
      if (
        !window.confirm(
          'Log out of Google Drive?\n\nThis removes the local copy of your data from this device. Your encrypted backup remains in your Google Drive.',
        )
      ) {
        return;
      }
      clearBackupActionError();
      void (async () => {
        try {
          await disconnectDriveBackup();
          if (!(await ctx.replaceData(emptyData(), []))) {
            showBackupActionError(
              'Logged out of Google Drive, but could not clear local data on this device.',
            );
            return;
          }
          clearDriveBackupStateAfterDelete();
          try {
            localStorage.removeItem('vsr:onboarding:v1');
          } catch {
            /* ignore blocked storage */
          }
          window.location.replace('./connect.html');
        } catch (error) {
          showBackupActionError(
            error instanceof Error ? error.message : 'Could not log out of Google Drive.',
          );
        }
      })();
    } else if (action === 'drive-backup-btn') {
      button.disabled = true;
      clearBackupActionError();
      showDriveProgress(
        'backup',
        'Backing up to Google Drive',
        'Encrypting your latest data and uploading it to your Google Drive folder…',
        backupsCard,
      );
      void (async () => {
        try {
          const result = await backupToDriveNow();
          if (result === 'uploaded') {
            await showDriveProgressDone(
              'Backup complete',
              'Your encrypted backup is safely stored in Google Drive.',
            );
          }
        } catch (error) {
          showBackupActionError(
            error instanceof Error ? error.message : 'Could not back up to Google Drive.',
          );
        } finally {
          hideDriveProgress();
          if (button.isConnected) button.disabled = false;
        }
      })();
    } else if (action === 'drive-restore-auto-btn') {
      button.disabled = true;
      clearBackupActionError();
      showDriveProgress(
        'restore',
        'Restoring from Google Drive',
        'Downloading your latest encrypted backup from Google Drive…',
        backupsCard,
      );
      void (async () => {
        try {
          const file = await restoreDriveBackupBytes();
          setDriveProgressContent(
            'restore',
            'Checking your backup',
            'Validating the backup and checking whether it needs your encryption password…',
          );
          await beginBackupImport(file.bytes, file.filename, {
            fromDrive: true,
            modifiedTime: file.modifiedTime,
          });
        } catch (error) {
          showBackupActionError(
            error instanceof Error ? error.message : 'Could not restore from Google Drive.',
          );
        } finally {
          hideDriveProgress();
          if (button.isConnected) button.disabled = false;
        }
      })();
    }
  });

  const exportBackup = async (): Promise<void> => {
    clearBackupActionError();
    try {
      // Read the complete database (after pending writes finish) so the backup
      // contains every record and every receipt/attachment image.
      const snapshot = await readDatabaseSnapshot();
      if (snapshot.data === undefined) {
        throw new Error('The local database has no saved data to back up.');
      }
      const backupData = normalizeData(snapshot.data);
      const password = backupData.settings.pdfPassword.trim();
      if (!password) {
        throw new Error('Set an encryption password before exporting a backup.');
      }
      const bytes = await buildBackupArchive(backupData, snapshot.receipts, new Date(), password);
      saveBinaryFile({
        bytes,
        filename: `viks-weekly-report-backup-${todayISO()}.zip`,
        mimeType: 'application/zip',
      });
    } catch (error) {
      console.error(error);
      const message = error instanceof Error ? error.message : '';
      showBackupActionError(
        message.startsWith('The local database') || message.startsWith('Set an encryption password')
          ? message
          : 'Could not export a backup on this device.',
      );
    }
  };

  const closeExportPasswordDialog = (): void => {
    if (exportPasswordDialog.open) exportPasswordDialog.close();
  };

  const resetExportPasswordDialog = (): void => {
    exportPasswordInput.value = '';
    exportPasswordError.hidden = true;
    exportPasswordError.textContent = '';
    exportPasswordSubmit.disabled = true;
    requestAnimationFrame(() => {
      if (exportPasswordDialog.open) exportPasswordInput.focus();
    });
  };

  exportPasswordInput.addEventListener('input', () => {
    exportPasswordError.hidden = true;
    exportPasswordError.textContent = '';
    exportPasswordSubmit.disabled = exportPasswordInput.value.trim() === '';
  });

  exportBtn.addEventListener('click', () => {
    if (ctx.data.settings.pdfPassword.trim() === '') {
      resetExportPasswordDialog();
      exportPasswordDialog.showModal();
      syncModalOpen();
      return;
    }
    void exportBackup();
  });

  exportPasswordClose.addEventListener('click', closeExportPasswordDialog);
  exportPasswordCancel.addEventListener('click', closeExportPasswordDialog);
  exportPasswordDialog.addEventListener('click', (event) => {
    if (isDialogBackdropClick(exportPasswordDialog, event)) closeExportPasswordDialog();
  });
  exportPasswordDialog.addEventListener('cancel', (event) => {
    if (event.target !== exportPasswordDialog) return;
    event.preventDefault();
    closeExportPasswordDialog();
  });
  exportPasswordDialog.addEventListener('close', () => {
    syncModalOpen();
  });

  exportPasswordForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const password = exportPasswordInput.value.slice(0, 256);
    if (password.trim() === '') {
      exportPasswordError.textContent = 'Enter an encryption password to export a backup.';
      exportPasswordError.hidden = false;
      exportPasswordInput.focus();
      return;
    }
    void (async () => {
      const previous = ctx.data.settings.pdfPassword;
      ctx.data.settings.pdfPassword = password;
      exportPasswordSubmit.disabled = true;
      const saved = await ctx.save();
      if (!saved) {
        ctx.data.settings.pdfPassword = previous;
        exportPasswordSubmit.disabled = false;
        exportPasswordError.textContent =
          'Could not save the encryption password. Check device storage and try again.';
        exportPasswordError.hidden = false;
        return;
      }
      passwordInput.value = password;
      passwordInput.placeholder = 'New encryption password';
      backupExportHint.textContent = 'Backups are locked with your saved encryption password.';
      exportBtn.title = 'Encrypted with your saved encryption password';
      closeExportPasswordDialog();
      await exportBackup();
    })();
  });

  importBtn.addEventListener('click', () => importFile.click());

  importFile.addEventListener('change', async () => {
    const file = importFile.files?.[0];
    importFile.value = '';
    if (!file) return;
    showDriveProgress(
      'restore',
      'Importing your backup',
      'Reading the backup file and checking whether it needs your encryption password…',
      backupsCard,
    );
    clearBackupActionError();
    try {
      await beginBackupImport(new Uint8Array(await file.arrayBuffer()), file.name);
    } catch (error) {
      showBackupActionError(
        error instanceof Error ? error.message : 'Could not import that backup.',
      );
    } finally {
      hideDriveProgress();
    }
  });

  importForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const pending = pendingImport;
    if (!pending) return;
    const password = importPasswordInput.value;
    if (password.trim() === '') {
      importPasswordError.textContent = 'Enter the encryption password.';
      importPasswordError.hidden = false;
      importPasswordInput.focus();
      return;
    }
    importPasswordError.hidden = true;
    importPasswordError.textContent = '';
    importPasswordSubmit.disabled = true;
    showDriveProgress(
      'restore',
      'Unlocking your backup',
      pending.fromDrive
        ? 'Decrypting your backup and preparing your data to restore…'
        : 'Decrypting the backup file and preparing your data to import…',
      backupsCard,
    );
    try {
      const imported = await parseBackupFile(pending.bytes, pending.filename, password);
      if (pendingImport !== pending) {
        hideDriveProgress();
        return;
      }
      pendingImport = null;
      importPasswordInput.value = '';
      if (importDialog.open) importDialog.close();
      await applyImportedBackup(imported, {
        filename: pending.filename,
        fromDrive: pending.fromDrive,
        modifiedTime: pending.modifiedTime,
      });
    } catch (error) {
      hideDriveProgress();
      if (pendingImport === pending) {
        importPasswordError.textContent =
          error instanceof Error ? error.message : 'Could not unlock that backup.';
        importPasswordError.hidden = false;
        importPasswordInput.select();
      }
    } finally {
      hideDriveProgress();
      importPasswordSubmit.disabled = false;
    }
  });

  let clearCheckingPassword = false;

  const closeClearDialog = (): void => {
    if (clearDialog.open) clearDialog.close();
  };

  const resetClearDialog = (): void => {
    const hasPassword = ctx.data.settings.pdfPassword.trim().length > 0;
    clearPasswordField.hidden = !hasPassword;
    clearPasswordInput.value = '';
    clearError.hidden = true;
    clearError.textContent = '';
    clearConfirm.disabled = hasPassword;
    clearLocalOnly.hidden = true;
    clearLocalOnly.disabled = false;
    clearCheckingPassword = false;
    requestAnimationFrame(() => {
      if (!clearDialog.open) return;
      if (hasPassword) clearPasswordInput.focus();
      else clearConfirm.focus();
    });
  };

  clearPasswordInput.addEventListener('input', () => {
    clearError.hidden = true;
    clearError.textContent = '';
    clearConfirm.disabled =
      ctx.data.settings.pdfPassword.trim().length > 0 && clearPasswordInput.value === '';
  });

  clearBtn.addEventListener('click', () => {
    if (!computeCanClearData()) return;
    resetClearDialog();
    if (!clearDialog.open) clearDialog.showModal();
    syncModalOpen();
  });

  clearClose.addEventListener('click', closeClearDialog);
  clearCancel.addEventListener('click', closeClearDialog);
  clearDialog.addEventListener('click', (event) => {
    if (isDialogBackdropClick(clearDialog, event)) closeClearDialog();
  });
  clearDialog.addEventListener('cancel', (event) => {
    if (event.target !== clearDialog) return;
    event.preventDefault();
    closeClearDialog();
  });
  clearDialog.addEventListener('close', () => {
    syncModalOpen();
  });

  const performClearData = async (deleteDriveBackups: boolean): Promise<void> => {
    if (clearCheckingPassword) return;
    const currentPassword = ctx.data.settings.pdfPassword;
    const passwordRequired = currentPassword.trim().length > 0;
    if (passwordRequired && clearPasswordInput.value !== currentPassword) {
      clearError.textContent =
        clearPasswordInput.value === ''
          ? 'Enter your encryption password to confirm.'
          : 'That encryption password is incorrect.';
      clearError.hidden = false;
      clearPasswordInput.focus();
      clearPasswordInput.select();
      return;
    }
    clearCheckingPassword = true;
    clearConfirm.disabled = true;
    clearLocalOnly.disabled = true;
    let driveDeleted = false;
    if (deleteDriveBackups && !offlineMode) {
      try {
        await deleteGoogleDriveBackups();
        driveDeleted = true;
        clearDriveBackupStateAfterDelete();
      } catch (error) {
        clearCheckingPassword = false;
        clearConfirm.disabled = false;
        clearLocalOnly.disabled = false;
        const message =
          error instanceof Error
            ? error.message
            : 'Could not remove the Google Drive backups. Check your connection and try again.';
        clearError.textContent = `${message} You can retry, or delete only the local copy on this device.`;
        clearError.hidden = false;
        clearLocalOnly.hidden = false;
        return;
      }
    }
    const ok = await ctx.replaceData(emptyData(), []);
    clearCheckingPassword = false;
    clearConfirm.disabled = passwordRequired && clearPasswordInput.value === '';
    clearLocalOnly.disabled = false;
    if (!ok) {
      clearError.textContent =
        'Could not delete the local data. Check device storage and try again.';
      clearError.hidden = false;
      return;
    }
    if (!driveDeleted) clearDriveBackupStateAfterDelete();
    closeClearDialog();
    ctx.render();
    refresh();
  };

  clearForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void performClearData(true);
  });

  clearLocalOnly.addEventListener('click', () => {
    void performClearData(false);
  });

  return () => {
    window.removeEventListener('vsr-drive-state', onDriveState);
  };
}

export interface BackupOverlayController {
  open: () => void;
  close: () => void;
  refresh: () => void;
}

export function initBackupOverlay(root: HTMLElement, ctx: AppContext): BackupOverlayController {
  const overlay = root.querySelector<HTMLDivElement>('#backups-overlay');
  const content = root.querySelector<HTMLDivElement>('#backups-overlay-content');
  const closeBtn = root.querySelector<HTMLButtonElement>('#backups-overlay-close');
  if (!overlay || !content || !closeBtn) {
    return { open: () => undefined, close: () => undefined, refresh: () => undefined };
  }

  let isOpen = false;
  let lastTrigger: HTMLElement | null = null;
  let cleanupContent: () => void = () => undefined;

  const syncModalOpen = (): void => {
    document.body.classList.toggle(
      'modal-open',
      isOpen || Boolean(document.querySelector('dialog[open]')),
    );
  };

  const mountContent = (): void => {
    cleanupContent();
    content.innerHTML = backupOverlayContentHtml(ctx);
    cleanupContent = initBackupOverlayContent(ctx, content, refresh, syncModalOpen);
  };

  const close = (): void => {
    if (!isOpen) return;
    isOpen = false;
    cleanupContent();
    cleanupContent = () => undefined;
    content.innerHTML = '';
    overlay.hidden = true;
    syncModalOpen();
    lastTrigger?.focus();
  };

  const refresh = (): void => {
    if (!isOpen) return;
    mountContent();
  };

  const open = (): void => {
    if (isOpen) return;
    const active = document.activeElement;
    lastTrigger = active instanceof HTMLElement ? active : null;
    isOpen = true;
    overlay.hidden = false;
    mountContent();
    syncModalOpen();
    requestAnimationFrame(() => closeBtn.focus());
  };

  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  document.addEventListener('keydown', (event) => {
    if (!isOpen || event.key !== 'Escape') return;
    if (document.querySelector('dialog[open]')) return;
    event.preventDefault();
    close();
  });

  return { open, close, refresh };
}
