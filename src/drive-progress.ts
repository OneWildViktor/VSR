import { icons } from './icons';

export type DriveProgressMode = 'backup' | 'restore' | 'report' | 'done';

let overlay: HTMLDialogElement | null = null;
let titleEl: HTMLParagraphElement | null = null;
let hintEl: HTMLParagraphElement | null = null;
let iconEl: HTMLSpanElement | null = null;
let busyTarget: HTMLElement | null = null;

function ensureOverlay(): void {
  if (overlay) return;
  const el = document.createElement('dialog');
  el.className = 'drive-progress-overlay';
  el.id = 'drive-progress-overlay';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('aria-atomic', 'true');
  el.addEventListener('cancel', (event) => event.preventDefault());
  el.innerHTML = `<div class="drive-progress-panel">
    <div class="drive-progress-head">
      <span class="drive-progress-icon" id="drive-progress-icon" aria-hidden="true"></span>
      <div class="drive-progress-copy">
        <p class="drive-progress-title" id="drive-progress-title"></p>
        <p class="drive-progress-hint" id="drive-progress-hint"></p>
      </div>
    </div>
    <div class="drive-progress-track" aria-hidden="true"><span></span></div>
  </div>`;
  document.body.appendChild(el);
  overlay = el;
  titleEl = el.querySelector<HTMLParagraphElement>('#drive-progress-title');
  hintEl = el.querySelector<HTMLParagraphElement>('#drive-progress-hint');
  iconEl = el.querySelector<HTMLSpanElement>('#drive-progress-icon');
}

export function setDriveProgressContent(
  mode: DriveProgressMode,
  title: string,
  hint: string,
): void {
  ensureOverlay();
  if (!overlay || !titleEl || !hintEl || !iconEl) return;
  overlay.dataset.mode = mode;
  titleEl.textContent = title;
  hintEl.textContent = hint;
  iconEl.innerHTML =
    mode === 'backup'
      ? icons.cloud
      : mode === 'restore'
        ? icons.cloudDownload
        : mode === 'report'
          ? icons.report
          : icons.check;
}

export function showDriveProgress(
  mode: 'backup' | 'restore' | 'report',
  title: string,
  hint: string,
  target?: HTMLElement,
): void {
  ensureOverlay();
  if (!overlay) return;
  setDriveProgressContent(mode, title, hint);
  if (!overlay.open) {
    if (typeof overlay.showModal === 'function') overlay.showModal();
    else overlay.setAttribute('open', '');
  }
  if (busyTarget && busyTarget !== target) busyTarget.removeAttribute('aria-busy');
  busyTarget = target ?? null;
  busyTarget?.setAttribute('aria-busy', 'true');
}

export function showDriveProgressDone(title: string, hint: string): Promise<void> {
  ensureOverlay();
  if (!overlay) return Promise.resolve();
  setDriveProgressContent('done', title, hint);
  if (!overlay.open) {
    if (typeof overlay.showModal === 'function') overlay.showModal();
    else overlay.setAttribute('open', '');
  }
  return new Promise((resolve) => {
    window.setTimeout(resolve, 650);
  });
}

export function hideDriveProgress(): void {
  if (overlay?.open && typeof overlay.close === 'function') overlay.close();
  else overlay?.removeAttribute('open');
  if (busyTarget) {
    busyTarget.removeAttribute('aria-busy');
    busyTarget = null;
  }
}
