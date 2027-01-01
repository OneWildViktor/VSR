import { icons } from './icons';

export interface ConfirmOptions {
  title: string;
  message: string;
  eyebrow?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  icon?: string;
}

let activeDialog: HTMLDialogElement | null = null;
let activeResolve: ((confirmed: boolean) => void) | null = null;

function syncModalState(): void {
  const hasOpenDialog = Boolean(document.querySelector('dialog[open]'));
  const hasBackupsOverlay = Boolean(document.querySelector('#backups-overlay:not([hidden])'));
  document.body.classList.toggle('modal-open', hasOpenDialog || hasBackupsOverlay);
}

function settleConfirm(confirmed: boolean): void {
  const dialog = activeDialog;
  const resolve = activeResolve;
  activeDialog = null;
  activeResolve = null;
  if (dialog?.open) dialog.close();
  dialog?.remove();
  syncModalState();
  resolve?.(confirmed);
}

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  if (activeDialog) settleConfirm(false);

  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'backup-dialog confirm-dialog';
    dialog.setAttribute('aria-labelledby', 'vsr-confirm-title');
    dialog.setAttribute('aria-describedby', 'vsr-confirm-message');
    dialog.innerHTML = `
      <form class="backup-dialog-card confirm-dialog-card" id="vsr-confirm-form" novalidate>
        <div class="backup-dialog-head confirm-dialog-head">
          <div class="confirm-heading">
            <span class="icon-tile confirm-dialog-icon" aria-hidden="true">${options.icon ?? (options.danger ? icons.alert : icons.info)}</span>
            <div>
              <p class="eyebrow">${options.eyebrow ?? 'Please confirm'}</p>
              <h2 id="vsr-confirm-title"></h2>
            </div>
          </div>
          <button type="button" class="icon-btn confirm-dialog-close" aria-label="Cancel" title="Cancel">${icons.x}</button>
        </div>
        <p class="muted confirm-dialog-message" id="vsr-confirm-message"></p>
        <div class="backup-dialog-actions confirm-dialog-actions">
          <button type="button" class="btn ghost confirm-dialog-cancel"></button>
          <button type="submit" class="btn ${options.danger ? 'confirm-danger' : 'primary'} confirm-dialog-submit"></button>
        </div>
      </form>
    `;
    const title = dialog.querySelector<HTMLHeadingElement>('#vsr-confirm-title')!;
    const message = dialog.querySelector<HTMLParagraphElement>('#vsr-confirm-message')!;
    const cancelBtn = dialog.querySelector<HTMLButtonElement>('.confirm-dialog-cancel')!;
    const submitBtn = dialog.querySelector<HTMLButtonElement>('.confirm-dialog-submit')!;
    const closeBtn = dialog.querySelector<HTMLButtonElement>('.confirm-dialog-close')!;
    const form = dialog.querySelector<HTMLFormElement>('#vsr-confirm-form')!;
    title.textContent = options.title;
    message.textContent = options.message;
    cancelBtn.textContent = options.cancelLabel ?? 'Cancel';
    submitBtn.textContent = options.confirmLabel ?? 'Confirm';

    cancelBtn.addEventListener('click', () => settleConfirm(false));
    closeBtn.addEventListener('click', () => settleConfirm(false));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      settleConfirm(true);
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) settleConfirm(false);
    });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      settleConfirm(false);
    });

    document.body.appendChild(dialog);
    activeDialog = dialog;
    activeResolve = resolve;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    document.body.classList.add('modal-open');
    requestAnimationFrame(() => {
      if (dialog.open) (options.danger ? cancelBtn : submitBtn).focus();
    });
  });
}
