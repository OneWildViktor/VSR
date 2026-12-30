import {
  backupNeedsPassword,
  parseBackupFile,
  tryParseEncryptedBackupWithPassword,
  type ImportedBackup,
} from './backup';
import { icons } from './icons';
import { TUTORIAL_SETUP_VALUES } from './tutorial-mode';
import type { Settings } from './types';

export type G4sChoice = 'yes' | 'no' | '';

export interface SetupWizardValues {
  storeName: string;
  managerName: string;
  pdfPassword: string;
  g4sEnabled: boolean;
}

export interface SetupWizardOptions {
  onSave: (values: SetupWizardValues) => Promise<boolean>;
  onDone: (imported?: boolean) => void;
  onImportBackup: (imported: ImportedBackup) => Promise<boolean>;
  tutorial?: { onSkip: () => void };
}

const TUTORIAL_STEP_LABELS = ['Store', 'Store manager', 'PDF & backups', 'G4S'];

const TUTORIAL_COPY = [
  'This is your store name — it appears at the top of every weekly report. We’ll use “Riverside Books & Coffee”.',
  'Next, your name and surname — this appears as “Prepared by” on reports. We’ll use “Vikram Patel”.',
  'Set an encryption password for PDFs and backups. For this tutorial it is shown in plain text and set to “1234”.',
  'Finally, choose whether your store uses G4S weekly cash collection. For this tutorial, Yes is selected.',
];

interface WizardStep {
  eyebrow: string;
  title: string;
  body: string;
  fieldsHtml: (values: SetupWizardValues, g4sChoice: G4sChoice) => string;
}

const STEPS: WizardStep[] = [
  {
    eyebrow: 'Step 1 of 4 · Store',
    title: 'What’s your store called?',
    body: 'This name appears at the top of every weekly report.',
    fieldsHtml: (values) => `<div class="field">
      <label for="setup-store">Store name</label>
      <input class="input" id="setup-store" type="text" maxlength="120" placeholder="e.g. Riverside Books &amp; Coffee" autocomplete="organization" value="${escapeAttr(values.storeName)}">
    </div>`,
  },
  {
    eyebrow: 'Step 2 of 4 · Store manager',
    title: 'What’s your name and surname?',
    body: 'You’re the store manager — this appears as “Prepared by” on reports.',
    fieldsHtml: (values) => `<div class="field">
      <label for="setup-manager">Your name and surname <span class="label-note">store manager</span></label>
      <input class="input" id="setup-manager" type="text" maxlength="120" placeholder="e.g. Alex Morgan" autocomplete="name" value="${escapeAttr(values.managerName)}">
    </div>`,
  },
  {
    eyebrow: 'Step 3 of 4 · PDF & backups',
    title: 'Set an encryption password',
    body: 'PDF reports, backups and Google Drive backups are encrypted with this encryption password. Store it somewhere safe.',
    fieldsHtml: (values) => `<div class="field">
      <label for="setup-password">Encryption password</label>
      <input class="input" id="setup-password" type="password" maxlength="256" placeholder="Enter an encryption password" autocomplete="new-password" spellcheck="false" autocapitalize="off" value="${escapeAttr(values.pdfPassword)}">
    </div>`,
  },
  {
    eyebrow: 'Step 4 of 4 · G4S',
    title: 'Does your store use G4S?',
    body: 'G4S collects cash in a weekly courier collection. Post Office deposits are always available on daily summaries.',
    fieldsHtml: (_values, g4sChoice) => `<fieldset class="setup-deposit-fieldset">
      <legend class="sr-only">Does your store use G4S?</legend>
      <label class="check-card" for="setup-g4s-yes">
        <input type="radio" id="setup-g4s-yes" name="setup-g4s" value="yes"${g4sChoice === 'yes' ? ' checked' : ''}>
        <span><strong>Yes</strong><small>Weekly cash collection by G4S courier.</small></span>
      </label>
      <label class="check-card" for="setup-g4s-no">
        <input type="radio" id="setup-g4s-no" name="setup-g4s" value="no"${g4sChoice === 'no' ? ' checked' : ''}>
        <span><strong>No</strong><small>No G4S weekly collection.</small></span>
      </label>
    </fieldset>`,
  },
];

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Setup is mandatory whenever store, manager and password are all empty. */
export function shouldShowSetupWizard(settings: Settings): boolean {
  return (
    settings.storeName.trim() === '' &&
    settings.managerName.trim() === '' &&
    settings.pdfPassword.trim() === ''
  );
}

export function startSetupWizard(options: SetupWizardOptions): void {
  if (document.querySelector('#setup-wizard-dialog')) return;

  const tutorial = options.tutorial;
  const values: SetupWizardValues = {
    storeName: tutorial ? TUTORIAL_SETUP_VALUES.storeName : '',
    managerName: tutorial ? TUTORIAL_SETUP_VALUES.managerName : '',
    pdfPassword: tutorial ? TUTORIAL_SETUP_VALUES.pdfPassword : '',
    g4sEnabled: tutorial ? TUTORIAL_SETUP_VALUES.g4sEnabled : false,
  };
  let g4sChoice: G4sChoice = tutorial ? 'yes' : '';
  let step = 0;
  let busy = false;

  const dialog = document.createElement('dialog');
  dialog.id = 'setup-wizard-dialog';
  dialog.className = `backup-dialog setup-wizard-dialog${tutorial ? ' is-tutorial' : ''}`;
  dialog.setAttribute('aria-labelledby', 'setup-wizard-title');
  dialog.innerHTML = `<form class="backup-dialog-card setup-wizard-card" id="setup-wizard-form" novalidate autocomplete="off">
    <div class="backup-dialog-head">
      <div>
        <p class="eyebrow" id="setup-wizard-step"></p>
        <h2 id="setup-wizard-title"></h2>
      </div>
    </div>
    <p class="muted" id="setup-wizard-body"></p>
    <div id="setup-wizard-fields"></div>
    <input type="file" id="setup-import-file" class="sr-only" accept=".zip,.json,application/zip,application/json" tabindex="-1" aria-hidden="true">
    <p class="form-error" id="setup-wizard-error" role="alert" hidden></p>
    <div class="setup-wizard-progress" id="setup-wizard-progress" aria-hidden="true"></div>
    <div class="backup-dialog-actions setup-dialog-actions">
      <button type="button" class="btn ghost" id="setup-wizard-import">${icons.upload}<span>Import backup</span></button>
      <button type="button" class="btn ghost" id="setup-wizard-back">Back</button>
      <button type="submit" class="btn primary" id="setup-wizard-next">Next</button>
    </div>
    ${
      tutorial
        ? `<div class="tutorial-next-popup" id="tutorial-next-popup" role="status" aria-live="polite">
             <div class="tutorial-next-copy">
               <p class="tutorial-next-eyebrow" id="tutorial-next-eyebrow"></p>
               <p class="tutorial-next-body" id="tutorial-next-body"></p>
             </div>
             <div class="tutorial-next-actions">
               <button type="button" class="btn ghost small" id="tutorial-skip-btn">Skip tutorial</button>
               <button type="button" class="btn primary small" id="tutorial-next-btn">Next</button>
             </div>
           </div>`
        : ''
    }
  </form>
  <dialog class="backup-dialog setup-import-password-dialog" id="setup-import-password-dialog" aria-labelledby="setup-import-password-title">
    <form class="backup-dialog-card" id="setup-import-password-form" novalidate>
      <div class="backup-dialog-head">
        <div>
          <p class="eyebrow">Encrypted backup</p>
          <h2 id="setup-import-password-title">Unlock backup</h2>
        </div>
        <button type="button" class="icon-btn" id="setup-import-password-close" aria-label="Cancel import">${icons.x}</button>
      </div>
      <p class="muted">Enter the encryption password that was set when this backup was exported.</p>
      <div class="field">
        <label for="setup-import-password">Encryption password</label>
        <input class="input" id="setup-import-password" type="password" maxlength="256" autocomplete="off" spellcheck="false" autocapitalize="off">
      </div>
      <p class="form-error" id="setup-import-password-error" role="alert" hidden></p>
      <div class="backup-dialog-actions">
        <button type="button" class="btn ghost" id="setup-import-password-cancel">Cancel</button>
        <button type="submit" class="btn primary" id="setup-import-password-submit">Unlock backup</button>
      </div>
    </form>
  </dialog>
  <div class="drive-progress-overlay" id="setup-progress-overlay" role="status" aria-live="polite" aria-atomic="true" hidden>
    <div class="drive-progress-panel">
      <div class="drive-progress-visual" aria-hidden="true">
        <span class="drive-progress-ring"></span>
        <span class="drive-progress-ring"></span>
        <span class="drive-progress-icon" id="setup-progress-icon">${icons.cloudDownload}</span>
        <span class="drive-progress-arrow drive-progress-arrow-1"></span>
        <span class="drive-progress-arrow drive-progress-arrow-2"></span>
        <span class="drive-progress-arrow drive-progress-arrow-3"></span>
      </div>
      <p class="drive-progress-title" id="setup-progress-title"></p>
      <p class="drive-progress-hint" id="setup-progress-hint"></p>
      <div class="drive-progress-track" aria-hidden="true"><span></span></div>
    </div>
  </div>`;
  document.body.appendChild(dialog);

  const form = dialog.querySelector<HTMLFormElement>('#setup-wizard-form')!;
  const stepEl = dialog.querySelector<HTMLParagraphElement>('#setup-wizard-step')!;
  const titleEl = dialog.querySelector<HTMLHeadingElement>('#setup-wizard-title')!;
  const bodyEl = dialog.querySelector<HTMLParagraphElement>('#setup-wizard-body')!;
  const fieldsEl = dialog.querySelector<HTMLDivElement>('#setup-wizard-fields')!;
  const errorEl = dialog.querySelector<HTMLParagraphElement>('#setup-wizard-error')!;
  const progressEl = dialog.querySelector<HTMLDivElement>('#setup-wizard-progress')!;
  const backBtn = dialog.querySelector<HTMLButtonElement>('#setup-wizard-back')!;
  const nextBtn = dialog.querySelector<HTMLButtonElement>('#setup-wizard-next')!;
  const importBtn = dialog.querySelector<HTMLButtonElement>('#setup-wizard-import')!;
  const importFile = dialog.querySelector<HTMLInputElement>('#setup-import-file')!;
  const importPasswordDialog = dialog.querySelector<HTMLDialogElement>(
    '#setup-import-password-dialog',
  )!;
  const importPasswordForm = dialog.querySelector<HTMLFormElement>(
    '#setup-import-password-form',
  )!;
  const importPasswordInput = dialog.querySelector<HTMLInputElement>('#setup-import-password')!;
  const importPasswordError = dialog.querySelector<HTMLParagraphElement>(
    '#setup-import-password-error',
  )!;
  const importPasswordSubmit = dialog.querySelector<HTMLButtonElement>(
    '#setup-import-password-submit',
  )!;
  const importPasswordClose = dialog.querySelector<HTMLButtonElement>(
    '#setup-import-password-close',
  )!;
  const importPasswordCancel = dialog.querySelector<HTMLButtonElement>(
    '#setup-import-password-cancel',
  )!;
  const progressOverlay = dialog.querySelector<HTMLDivElement>('#setup-progress-overlay')!;
  const progressTitle = dialog.querySelector<HTMLParagraphElement>('#setup-progress-title')!;
  const progressHint = dialog.querySelector<HTMLParagraphElement>('#setup-progress-hint')!;
  const progressIcon = dialog.querySelector<HTMLSpanElement>('#setup-progress-icon')!;
  const tutorialEyebrow = dialog.querySelector<HTMLParagraphElement>('#tutorial-next-eyebrow');
  const tutorialBody = dialog.querySelector<HTMLParagraphElement>('#tutorial-next-body');
  const tutorialNextBtn = dialog.querySelector<HTMLButtonElement>('#tutorial-next-btn');
  const tutorialSkipBtn = dialog.querySelector<HTMLButtonElement>('#tutorial-skip-btn');

  const showProgress = (mode: 'restore' | 'done', title: string, hint: string): void => {
    progressOverlay.dataset.mode = mode;
    progressTitle.textContent = title;
    progressHint.textContent = hint;
    progressIcon.innerHTML = mode === 'done' ? icons.check : icons.cloudDownload;
    progressOverlay.hidden = false;
    dialog.setAttribute('aria-busy', 'true');
  };

  const hideProgress = (): void => {
    progressOverlay.hidden = true;
    dialog.removeAttribute('aria-busy');
  };

  const showProgressDone = (title: string, hint: string): Promise<void> => {
    showProgress('done', title, hint);
    return new Promise((resolve) => {
      window.setTimeout(resolve, 650);
    });
  };

  const setBusy = (value: boolean): void => {
    busy = value;
    nextBtn.disabled = value;
    backBtn.disabled = value;
    importBtn.disabled = value;
    if (tutorialNextBtn) tutorialNextBtn.disabled = value;
    if (tutorialSkipBtn) tutorialSkipBtn.disabled = value;
  };

  const clearError = (): void => {
    errorEl.hidden = true;
    errorEl.textContent = '';
    fieldsEl.querySelectorAll('.has-error').forEach((el) => el.classList.remove('has-error'));
    fieldsEl
      .querySelectorAll('[aria-invalid="true"]')
      .forEach((el) => el.removeAttribute('aria-invalid'));
  };

  const showError = (message: string, selector?: string): void => {
    clearError();
    errorEl.textContent = message;
    errorEl.hidden = false;
    if (!selector) return;
    const field = fieldsEl.querySelector<HTMLElement>(selector);
    if (!field) return;
    field.setAttribute('aria-invalid', 'true');
    field.closest('.field, .check-card')?.classList.add('has-error');
    field.focus();
  };

  const syncValues = (): void => {
    if (step === 0) {
      values.storeName = fieldsEl.querySelector<HTMLInputElement>('#setup-store')?.value ?? '';
    } else if (step === 1) {
      values.managerName = fieldsEl.querySelector<HTMLInputElement>('#setup-manager')?.value ?? '';
    } else if (step === 2) {
      values.pdfPassword = fieldsEl.querySelector<HTMLInputElement>('#setup-password')?.value ?? '';
    } else {
      const checked = fieldsEl.querySelector<HTMLInputElement>('input[name="setup-g4s"]:checked');
      g4sChoice = checked ? (checked.value as G4sChoice) : '';
    }
  };

  const renderStep = (): void => {
    const def = STEPS[step];
    stepEl.textContent = tutorial ? (TUTORIAL_STEP_LABELS[step] ?? def.eyebrow) : def.eyebrow;
    titleEl.textContent = def.title;
    bodyEl.textContent = def.body;
    fieldsEl.innerHTML = def.fieldsHtml(values, g4sChoice);
    errorEl.hidden = true;
    errorEl.textContent = '';
    backBtn.hidden = step === 0;
    nextBtn.textContent = step === STEPS.length - 1 ? 'Finish setup' : 'Next';
    progressEl.innerHTML = STEPS.map(
      (_, index) => `<span class="${index === step ? 'is-active' : index < step ? 'is-done' : ''}"></span>`,
    ).join('');
    if (tutorial) {
      fieldsEl.querySelectorAll<HTMLInputElement>('input').forEach((input) => {
        input.disabled = true;
        if (input.id === 'setup-password') input.type = 'text';
      });
      fieldsEl.querySelectorAll<HTMLSelectElement | HTMLTextAreaElement>('select, textarea').forEach((field) => {
        field.disabled = true;
      });
      if (tutorialEyebrow) {
        tutorialEyebrow.textContent = `Tutorial · ${TUTORIAL_STEP_LABELS[step] ?? 'Setup'}`;
      }
      if (tutorialBody) tutorialBody.textContent = TUTORIAL_COPY[step] ?? '';
      requestAnimationFrame(() => {
        if (dialog.open) tutorialNextBtn?.focus();
      });
      return;
    }
    requestAnimationFrame(() => {
      if (!dialog.open) return;
      const target =
        fieldsEl.querySelector<HTMLElement>(
          'input[type="radio"]:checked, input:not([type="radio"])',
        ) ?? fieldsEl.querySelector<HTMLElement>('input');
      target?.focus();
    });
  };

  const finish = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const saved = await options.onSave({
      storeName: values.storeName.trim().slice(0, 120),
      managerName: values.managerName.trim().slice(0, 120),
      pdfPassword: values.pdfPassword.slice(0, 256),
      g4sEnabled: g4sChoice === 'yes',
    });
    setBusy(false);
    if (!saved) {
      showError('Could not save your setup. Check that app storage is available and try again.');
      return;
    }
    dialog.close();
    options.onDone();
  };

  let pendingImport: { bytes: Uint8Array; filename: string } | null = null;

  const resetImportPasswordDialog = (): void => {
    pendingImport = null;
    importPasswordInput.value = '';
    importPasswordError.hidden = true;
    importPasswordError.textContent = '';
    importPasswordSubmit.disabled = false;
  };

  const closeImportPasswordDialog = (): void => {
    if (importPasswordDialog.open) importPasswordDialog.close();
  };

  const applyImportedBackup = async (imported: ImportedBackup): Promise<void> => {
    setBusy(true);
    let ok = false;
    try {
      ok = await options.onImportBackup(imported);
    } catch (error) {
      console.error(error);
    }
    if (!ok) {
      setBusy(false);
      hideProgress();
      showError('Could not import that backup. Check that app storage is available and try again.');
      return;
    }
    closeImportPasswordDialog();
    await showProgressDone(
      'Backup imported',
      'Your data has been replaced with the imported backup.',
    );
    hideProgress();
    dialog.close();
    options.onDone(true);
  };

  const loadBackupBytes = async (bytes: Uint8Array, filename: string): Promise<void> => {
    if (bytes.length > 200_000_000) {
      throw new Error('That file is too large to be a backup from Vik’s Store Report.');
    }
    if (await backupNeedsPassword(bytes, filename)) {
      const imported = await tryParseEncryptedBackupWithPassword(
        bytes,
        filename,
        values.pdfPassword,
      );
      if (imported) {
        await applyImportedBackup(imported);
        return;
      }
      hideProgress();
      pendingImport = { bytes, filename };
      importPasswordInput.value = '';
      importPasswordError.hidden = true;
      importPasswordError.textContent = '';
      importPasswordSubmit.disabled = false;
      importPasswordDialog.showModal();
      requestAnimationFrame(() => {
        if (importPasswordDialog.open) importPasswordInput.focus();
      });
      return;
    }
    const imported = await parseBackupFile(bytes, filename);
    await applyImportedBackup(imported);
  };

  importBtn.addEventListener('click', () => {
    if (busy) return;
    syncValues();
    importFile.click();
  });

  importFile.addEventListener('change', async () => {
    const file = importFile.files?.[0];
    importFile.value = '';
    if (!file) return;
    clearError();
    importBtn.disabled = true;
    showProgress(
      'restore',
      'Importing your backup',
      'Reading the backup file and checking whether it needs your encryption password…',
    );
    try {
      await loadBackupBytes(new Uint8Array(await file.arrayBuffer()), file.name);
    } catch (error) {
      showError(error instanceof Error ? error.message : 'Could not import that backup.');
    } finally {
      hideProgress();
      if (!busy) importBtn.disabled = false;
    }
  });

  importPasswordDialog.addEventListener('close', resetImportPasswordDialog);
  importPasswordClose.addEventListener('click', closeImportPasswordDialog);
  importPasswordCancel.addEventListener('click', closeImportPasswordDialog);

  importPasswordForm.addEventListener('submit', async (event) => {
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
    showProgress(
      'restore',
      'Unlocking your backup',
      'Decrypting the backup file and preparing your data to import…',
    );
    try {
      const imported = await parseBackupFile(pending.bytes, pending.filename, password);
      if (pendingImport !== pending) {
        hideProgress();
        return;
      }
      pendingImport = null;
      importPasswordInput.value = '';
      closeImportPasswordDialog();
      await applyImportedBackup(imported);
    } catch (error) {
      hideProgress();
      if (pendingImport === pending) {
        importPasswordError.textContent =
          error instanceof Error ? error.message : 'Could not unlock that backup.';
        importPasswordError.hidden = false;
        importPasswordInput.select();
      }
    } finally {
      hideProgress();
      importPasswordSubmit.disabled = false;
    }
  });

  fieldsEl.addEventListener('input', clearError);
  fieldsEl.addEventListener('change', clearError);

  backBtn.addEventListener('click', () => {
    if (busy || step === 0) return;
    syncValues();
    clearError();
    step -= 1;
    renderStep();
  });

  if (tutorial && tutorialNextBtn) {
    tutorialNextBtn.addEventListener('click', () => {
      if (busy) return;
      clearError();
      if (step < STEPS.length - 1) {
        step += 1;
        renderStep();
        return;
      }
      syncValues();
      void finish();
    });
    tutorialSkipBtn?.addEventListener('click', () => {
      if (busy) return;
      dialog.close();
      tutorial.onSkip();
    });
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy || tutorial) return;
    syncValues();
    clearError();

    if (step === 0 && values.storeName.trim() === '') {
      return showError('Enter your store name.', '#setup-store');
    }
    if (step === 1 && values.managerName.trim() === '') {
      return showError('Enter your name and surname.', '#setup-manager');
    }
    if (step === 2 && values.pdfPassword.trim() === '') {
      return showError('Enter an encryption password for PDFs and backups.', '#setup-password');
    }
    if (step === 3 && g4sChoice === '') {
      return showError('Choose yes or no.');
    }

    if (step < STEPS.length - 1) {
      step += 1;
      renderStep();
      return;
    }
    void finish();
  });

  dialog.addEventListener('cancel', (event) => {
    // Setup is mandatory; Escape cannot dismiss the wizard.
    event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    closeImportPasswordDialog();
    document.body.classList.remove('modal-open');
  });

  dialog.showModal();
  document.body.classList.add('modal-open');
  renderStep();
}
