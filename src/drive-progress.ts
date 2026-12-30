import { icons } from './icons';

export type DriveProgressMode = 'backup' | 'restore' | 'done';

let overlay: HTMLDivElement | null = null;
let titleEl: HTMLParagraphElement | null = null;
let hintEl: HTMLParagraphElement | null = null;
let iconEl: HTMLSpanElement | null = null;
let busyTarget: HTMLElement | null = null;

function ensureOverlay(): void {
  if (overlay) return;
  const el = document.createElement('div');
  el.className = 'drive-progress-overlay';
  el.id = 'drive-progress-overlay';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('aria-atomic', 'true');
  el.hidden = true;
  el.innerHTML = `<div class="drive-progress-panel">
    <div class="drive-progress-visual" aria-hidden="true">
      <span class="drive-progress-ring"></span>
      <span class="drive-progress-ring"></span>
      <span class="drive-progress-icon" id="drive-progress-icon"></span>
      <span class="drive-progress-arrow drive-progress-arrow-1"></span>
      <span class="drive-progress-arrow drive-progress-arrow-2"></span>
      <span class="drive-progress-arrow drive-progress-arrow-3"></span>
    </div>
    <p class="drive-progress-title" id="drive-progress-title"></p>
    <p class="drive-progress-hint" id="drive-progress-hint"></p>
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
    mode === 'backup' ? icons.cloud : mode === 'restore' ? icons.cloudDownload : icons.check;
}

export function showDriveProgress(
  mode: 'backup' | 'restore',
  title: string,
  hint: string,
  target?: HTMLElement,
): void {
  ensureOverlay();
  if (!overlay) return;
  setDriveProgressContent(mode, title, hint);
  overlay.hidden = false;
  if (busyTarget && busyTarget !== target) busyTarget.removeAttribute('aria-busy');
  busyTarget = target ?? null;
  busyTarget?.setAttribute('aria-busy', 'true');
}

export function showDriveProgressDone(title: string, hint: string): Promise<void> {
  setDriveProgressContent('done', title, hint);
  return new Promise((resolve) => {
    window.setTimeout(resolve, 650);
  });
}

export function hideDriveProgress(): void {
  if (overlay) overlay.hidden = true;
  if (busyTarget) {
    busyTarget.removeAttribute('aria-busy');
    busyTarget = null;
  }
}
