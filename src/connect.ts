import {
  backupNeedsPassword,
  parseBackupFile,
  tryParseEncryptedBackupWithPassword,
  type ImportedBackup,
} from './backup';
import { readDatabaseSnapshot, replaceDatabaseData } from './database';
import {
  clearDriveBackupStateAfterDelete,
  clearPendingAutoBackup,
  restoreDriveBackupBytes,
} from './drive-backup';
import {
  deleteGoogleDriveBackups,
  disconnectGoogleDrive,
  exchangeDriveSessionCode,
  hasKnownDriveConnection,
  startGoogleDriveAuthRedirect,
  verifyDriveAccess,
  type DriveBackupFile,
} from './google-drive';
import { markOnboardingSeen } from './onboarding';
import { clearOfflineMode, enableOfflineMode } from './offline-mode';
import { initAppUpdateHandler } from './app-update';
import { countWeeklyReports, emptyData, normalizeData } from './store';
import { clearTutorialMode } from './tutorial-mode';

// A normal connect or app start must not inherit a stale tutorial session flag.
clearTutorialMode();

const CONNECT_LABEL = 'Login with Google';

const button = document.querySelector<HTMLButtonElement>('#connect-drive-btn')!;
const label = document.querySelector<HTMLSpanElement>('#connect-drive-label')!;
const status = document.querySelector<HTMLParagraphElement>('#connect-status')!;
const restoreDialog = document.querySelector<HTMLDialogElement>('#restore-dialog')!;
const restoreForm = document.querySelector<HTMLFormElement>('#restore-form')!;
const restoreInput = document.querySelector<HTMLInputElement>('#restore-password')!;
const restoreError = document.querySelector<HTMLParagraphElement>('#restore-error')!;
const restoreSubmit = document.querySelector<HTMLButtonElement>('#restore-submit')!;
const restoreChoiceDialog = document.querySelector<HTMLDialogElement>('#restore-choice-dialog')!;
const keepLocalBtn = document.querySelector<HTMLButtonElement>('#keep-local-btn')!;
const replaceDriveBtn = document.querySelector<HTMLButtonElement>('#replace-drive-btn')!;
const otherAccountBtn = document.querySelector<HTMLButtonElement>('#restore-other-account-btn')!;
const startFreshBtn = document.querySelector<HTMLButtonElement>('#restore-start-fresh-btn')!;
const offlineStartBtn = document.querySelector<HTMLButtonElement>('#offline-start-btn')!;
const confirmDialog = document.querySelector<HTMLDialogElement>('#confirm-dialog')!;
const confirmForm = document.querySelector<HTMLFormElement>('#confirm-form')!;
const confirmEyebrow = document.querySelector<HTMLParagraphElement>('#confirm-dialog-eyebrow')!;
const confirmTitle = document.querySelector<HTMLHeadingElement>('#confirm-dialog-title')!;
const confirmMessage = document.querySelector<HTMLParagraphElement>('#confirm-dialog-message')!;
const confirmCancelBtn = document.querySelector<HTMLButtonElement>('#confirm-cancel')!;
const confirmSubmitBtn = document.querySelector<HTMLButtonElement>('#confirm-submit')!;

let pendingBackup: DriveBackupFile | null = null;
let openingTimer: number | undefined;
let confirmResolve: ((confirmed: boolean) => void) | null = null;

function settleConfirm(confirmed: boolean): void {
  if (confirmDialog.open) confirmDialog.close();
  const resolve = confirmResolve;
  confirmResolve = null;
  resolve?.(confirmed);
}

confirmCancelBtn.addEventListener('click', () => settleConfirm(false));
confirmForm.addEventListener('submit', (event) => {
  event.preventDefault();
  settleConfirm(true);
});
confirmDialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  settleConfirm(false);
});
confirmDialog.addEventListener('click', (event) => {
  if (event.target === confirmDialog) settleConfirm(false);
});

function askConfirm(
  title: string,
  message: string,
  confirmLabel: string,
  eyebrow = 'Please confirm',
): Promise<boolean> {
  confirmEyebrow.textContent = eyebrow;
  confirmTitle.textContent = title;
  confirmMessage.textContent = message;
  confirmSubmitBtn.textContent = confirmLabel;
  return new Promise((resolve) => {
    confirmResolve = resolve;
    confirmDialog.showModal();
    requestAnimationFrame(() => {
      if (confirmDialog.open) confirmCancelBtn.focus();
    });
  });
}

function resetConnectButton(): void {
  button.disabled = false;
  label.textContent = CONNECT_LABEL;
}

function setStatus(message: string): void {
  status.textContent = message;
  status.classList.remove('is-error');
}

function showError(message: string): void {
  status.textContent = message;
  status.classList.add('is-error');
  resetConnectButton();
}

function showWorking(message: string, labelText = 'Opening Google…'): void {
  setStatus(message);
  button.disabled = true;
  label.textContent = labelText;
}

function showRestoreError(message: string): void {
  restoreError.textContent = message;
  restoreError.hidden = false;
  restoreSubmit.disabled = false;
  restoreInput.focus();
  restoreInput.select();
}

function closeRestoreDialogs(): void {
  if (restoreDialog.open) restoreDialog.close();
  if (restoreChoiceDialog.open) restoreChoiceDialog.close();
}

function openRestoreDialog(): void {
  if (restoreChoiceDialog.open) restoreChoiceDialog.close();
  if (!restoreDialog.open) restoreDialog.showModal();
  requestAnimationFrame(() => {
    if (!restoreDialog.open) return;
    restoreInput.focus();
    restoreInput.select();
  });
}

function openRestoreChoiceDialog(): void {
  if (restoreDialog.open) restoreDialog.close();
  if (!restoreChoiceDialog.open) restoreChoiceDialog.showModal();
  requestAnimationFrame(() => {
    if (restoreChoiceDialog.open) restoreChoiceDialog.focus();
  });
}

function goToApp(delay = 0, target = './index.html'): void {
  clearTutorialMode();
  window.clearTimeout(openingTimer);
  if (delay > 0) {
    openingTimer = window.setTimeout(() => {
      window.location.replace(target);
    }, delay);
  } else {
    window.location.replace(target);
  }
}

async function openAppAfterBackupCheck(hasLocal: boolean): Promise<void> {
  if (hasLocal) {
    setStatus('No Google Drive backup found yet. Opening your local data…');
    label.textContent = 'Opening app…';
    button.disabled = true;
    goToApp(900);
    return;
  }
  setStatus('No backup found in Google Drive. Let’s set up your settings…');
  label.textContent = 'Setting up…';
  button.disabled = true;
  goToApp(1800);
}

async function hasLocalData(): Promise<boolean> {
  try {
    const snapshot = await readDatabaseSnapshot();
    if (snapshot.receipts.length > 0) return true;
    if (snapshot.data === undefined) return false;
    const data = normalizeData(snapshot.data);
    return (
      Object.keys(data.entries).length > 0 ||
      countWeeklyReports(data) > 0 ||
      data.settings.storeName.trim() !== '' ||
      data.settings.managerName.trim() !== '' ||
      data.settings.pdfPassword.trim() !== ''
    );
  } catch {
    return false;
  }
}

async function downloadExistingBackup(): Promise<DriveBackupFile | null> {
  try {
    return await restoreDriveBackupBytes();
  } catch (error) {
    if (
      error instanceof Error &&
      /no google drive backups|no automatic backup/i.test(error.message)
    ) {
      return null;
    }
    throw error;
  }
}

async function getLocalEncryptionPassword(): Promise<string> {
  try {
    const snapshot = await readDatabaseSnapshot();
    if (snapshot.data === undefined) return '';
    return normalizeData(snapshot.data).settings.pdfPassword;
  } catch {
    return '';
  }
}

async function applyRestoredBackup(imported: ImportedBackup): Promise<void> {
  await replaceDatabaseData(imported.data, imported.receipts);
  clearPendingAutoBackup();
  markOnboardingSeen();
  closeRestoreDialogs();
  pendingBackup = null;
  setStatus('Backup restored — opening the app…');
  label.textContent = 'Opening app…';
  goToApp(900);
}

async function completeRestore(backup: DriveBackupFile, password = ''): Promise<void> {
  const imported = await parseBackupFile(backup.bytes, backup.filename, password);
  await applyRestoredBackup(imported);
}

async function beginRestore(backup: DriveBackupFile): Promise<void> {
  setStatus('Backup found — checking encryption…');
  if (await backupNeedsPassword(backup.bytes, backup.filename)) {
    const currentPassword = await getLocalEncryptionPassword();
    const imported = await tryParseEncryptedBackupWithPassword(
      backup.bytes,
      backup.filename,
      currentPassword,
    );
    if (imported) {
      setStatus('Backup found — restoring your data…');
      await applyRestoredBackup(imported);
      return;
    }
    pendingBackup = backup;
    restoreError.hidden = true;
    restoreError.textContent = '';
    restoreInput.value = '';
    restoreSubmit.disabled = false;
    setStatus('Backup found — enter your encryption password to restore it.');
    label.textContent = 'Backup found';
    openRestoreDialog();
    return;
  }
  setStatus('Backup found — restoring your data…');
  await completeRestore(backup);
}

async function restoreFromDrive(): Promise<void> {
  button.disabled = true;
  label.textContent = 'Checking backup…';
  setStatus('Connected. Checking Google Drive for an existing backup…');
  try {
    const localData = await hasLocalData();
    const backup = await downloadExistingBackup();
    if (!backup) {
      await openAppAfterBackupCheck(localData);
      return;
    }
    if (localData) {
      pendingBackup = backup;
      keepLocalBtn.disabled = false;
      replaceDriveBtn.disabled = false;
      setStatus('A Google Drive backup was found. Choose whether to keep this device’s data or restore it.');
      label.textContent = 'Backup found';
      openRestoreChoiceDialog();
      return;
    }
    await beginRestore(backup);
  } catch (error) {
    showError(
      error instanceof Error
        ? error.message
        : 'Could not check Google Drive for a backup. Try again.',
    );
  }
}

async function checkConnection(): Promise<void> {
  const status = await verifyDriveAccess();
  if (status === 'connected' || (status === 'unavailable' && hasKnownDriveConnection())) {
    clearOfflineMode();
    label.textContent = 'Opening app…';
    goToApp();
    return;
  }
  resetConnectButton();
}

button.addEventListener('click', () => {
  clearTutorialMode();
  clearOfflineMode();
  showWorking('Sign in with Google to continue.', 'Redirecting to Google…');
  startGoogleDriveAuthRedirect();
});

offlineStartBtn.addEventListener('click', () => {
  clearTutorialMode();
  enableOfflineMode();
  offlineStartBtn.disabled = true;
  offlineStartBtn.textContent = 'Opening…';
  setStatus('Data stays on this device and automatic backups are off.');
  goToApp(250, './index.html?local=1');
});

keepLocalBtn.addEventListener('click', () => {
  closeRestoreDialogs();
  pendingBackup = null;
  setStatus('Opening your local data…');
  label.textContent = 'Opening app…';
  goToApp(600);
});

replaceDriveBtn.addEventListener('click', () => {
  const backup = pendingBackup;
  if (!backup) return;
  keepLocalBtn.disabled = true;
  replaceDriveBtn.disabled = true;
  closeRestoreDialogs();
  void beginRestore(backup).catch((error: unknown) => {
    showError(
      error instanceof Error ? error.message : 'Could not restore that Google Drive backup.',
    );
  });
});

otherAccountBtn.addEventListener('click', () => {
  restoreError.hidden = true;
  restoreError.textContent = '';
  otherAccountBtn.disabled = true;
  startFreshBtn.disabled = true;
  setStatus('Disconnecting this Google account…');
  void disconnectGoogleDrive()
    .then(() => {
      window.location.reload();
    })
    .catch((error: unknown) => {
      otherAccountBtn.disabled = false;
      startFreshBtn.disabled = false;
      showRestoreError(
        error instanceof Error ? error.message : 'Could not switch Google account. Try again.',
      );
    });
});

startFreshBtn.addEventListener('click', () => {
  void (async () => {
    const confirmed = await askConfirm(
      'Start fresh?',
      'This will permanently delete the existing backup from your Google Drive, then let you set up new data.',
      'Delete backup & start fresh',
      'Google Drive backup',
    );
    if (!confirmed) return;
    restoreError.hidden = true;
    restoreError.textContent = '';
    otherAccountBtn.disabled = true;
    startFreshBtn.disabled = true;
    restoreSubmit.disabled = true;
    setStatus('Deleting the old Google Drive backup…');
    try {
      await deleteGoogleDriveBackups();
      await replaceDatabaseData(emptyData(), []);
      clearDriveBackupStateAfterDelete();
      try {
        localStorage.removeItem('vsr:onboarding:v1');
      } catch {
        /* ignore blocked storage */
      }
      closeRestoreDialogs();
      pendingBackup = null;
      setStatus('Old backup deleted. Let’s set up your settings…');
      label.textContent = 'Setting up…';
      goToApp(900);
    } catch (error) {
      restoreSubmit.disabled = false;
      otherAccountBtn.disabled = false;
      startFreshBtn.disabled = false;
      showRestoreError(
        error instanceof Error ? error.message : 'Could not delete the old Google Drive backup.',
      );
    }
  })();
});

restoreForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const backup = pendingBackup;
  if (!backup) return;
  const password = restoreInput.value;
  if (password.trim() === '') {
    showRestoreError('Enter the encryption password.');
    return;
  }
  restoreError.hidden = true;
  restoreError.textContent = '';
  restoreSubmit.disabled = true;
  void completeRestore(backup, password)
    .catch((error: unknown) => {
      showRestoreError(
        error instanceof Error ? error.message : 'Could not unlock that backup.',
      );
    })
    .finally(() => {
      restoreSubmit.disabled = false;
    });
});

async function handleRedirectAuthResult(
  authStatus: string,
  detail: string,
  code: string,
): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  params.delete('auth');
  params.delete('detail');
  params.delete('session');
  params.delete('code');
  params.delete('v');
  const query = params.toString();
  window.history.replaceState(
    null,
    '',
    `${window.location.pathname}${query ? `?${query}` : ''}`,
  );
  if (authStatus === 'connected') {
    if (code) {
      setStatus('Finishing Google Drive sign-in…');
      const exchanged = await exchangeDriveSessionCode(code);
      if (!exchanged) {
        showError('Could not finish Google Drive sign-in. Try again.');
        return;
      }
    }
    clearOfflineMode();
    label.textContent = 'Checking backup…';
    void restoreFromDrive();
    return;
  }
  showError(
    detail === 'access_denied'
      ? 'Google Drive access was cancelled.'
      : 'Could not connect Google Drive. Try again.',
  );
}

restoreDialog.addEventListener('cancel', (event) => {
  event.preventDefault();
});
restoreChoiceDialog.addEventListener('cancel', (event) => {
  event.preventDefault();
});

void initAppUpdateHandler({ autoApply: true });

const initialParams = new URLSearchParams(window.location.search);
const initialHashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
const initialAuthStatus = initialParams.get('auth');
if (initialAuthStatus) {
  void handleRedirectAuthResult(
    initialAuthStatus,
    initialParams.get('detail') ?? '',
    initialHashParams.get('code') ?? initialParams.get('code') ?? '',
  );
} else if (initialParams.get('choose') === '1') {
  initialParams.delete('choose');
  const query = initialParams.toString();
  window.history.replaceState(
    null,
    '',
    `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
  );
  resetConnectButton();
} else {
  void checkConnection();
}
