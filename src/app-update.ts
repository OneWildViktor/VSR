import { esc } from './dom';
import { icons } from './icons';
import { isOfflineMode } from './offline-mode';
import {
  classifyUpdateAvailability,
  getTopbarControls,
} from './topbar-controls';
import { isTutorialMode } from './tutorial-mode';
import { APP_RELEASE } from './version';

const UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;
const BACKUP_UPDATE_DELAY_MS = 900;
const PENDING_UPDATE_KEY = 'vsr:update:pending';
const UPDATE_PROGRESS_MS = 1100;
const UPDATE_SUCCESS_HOLD_MS = 1000;
const UPDATE_FADE_MS = 260;

let updateSW: ((reloadPage?: boolean) => Promise<void>) | null = null;
let updateAvailable = false;
let latestRelease: string | null = null;
let swUpdateReady = false;
let applyingUpdate = false;
let registration: ServiceWorkerRegistration | undefined;
let checkTimer: number | undefined;
let watchersStarted = false;

export interface PendingUpdate {
  from: string;
  to: string;
}

export function parsePendingUpdate(raw: string | null): PendingUpdate | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PendingUpdate> | null;
    if (
      !value ||
      typeof value.from !== 'string' ||
      !value.from ||
      typeof value.to !== 'string' ||
      !value.to
    ) {
      return null;
    }
    return { from: value.from, to: value.to };
  } catch {
    return null;
  }
}

function readPendingUpdate(): PendingUpdate | null {
  try {
    const raw = sessionStorage.getItem(PENDING_UPDATE_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(PENDING_UPDATE_KEY);
    return parsePendingUpdate(raw);
  } catch {
    return null;
  }
}

function storePendingUpdate(update: PendingUpdate): void {
  try {
    sessionStorage.setItem(PENDING_UPDATE_KEY, JSON.stringify(update));
  } catch {
    /* ignore blocked storage */
  }
}

function clearPendingUpdate(): void {
  try {
    sessionStorage.removeItem(PENDING_UPDATE_KEY);
  } catch {
    /* ignore blocked storage */
  }
}

function showUpdateAnimation(pending: PendingUpdate): void {
  if (document.querySelector('#update-animation')) return;
  const root = document.createElement('div');
  root.id = 'update-animation';
  root.className = 'update-animation';
  root.setAttribute('role', 'status');
  root.setAttribute('aria-live', 'polite');
  root.innerHTML = `
    <div class="update-animation-card">
      <div class="update-animation-icon" aria-hidden="true">
        <span class="update-animation-spinner">${icons.refresh}</span>
        <span class="update-animation-check">${icons.check}</span>
      </div>
      <div class="update-animation-copy">
        <p class="update-animation-title">Updating app</p>
        <p class="update-animation-versions">
          <span class="update-version update-version-from">${esc(pending.from)}</span>
          <span class="update-version-arrow" aria-hidden="true">→</span>
          <span class="update-version update-version-to">${esc(pending.to)}</span>
        </p>
      </div>
      <div class="update-animation-bar" aria-hidden="true"><span></span></div>
    </div>
  `;
  document.body.appendChild(root);
  const title = root.querySelector<HTMLParagraphElement>('.update-animation-title');
  window.setTimeout(() => {
    root.classList.add('is-done');
    if (title) title.textContent = 'Updated successfully';
  }, UPDATE_PROGRESS_MS);
  window.setTimeout(() => root.classList.add('is-leaving'), UPDATE_PROGRESS_MS + UPDATE_SUCCESS_HOLD_MS);
  window.setTimeout(
    () => root.remove(),
    UPDATE_PROGRESS_MS + UPDATE_SUCCESS_HOLD_MS + UPDATE_FADE_MS,
  );
}

function renderUpdateButton(): void {
  const controls = getTopbarControls({
    tutorial: isTutorialMode(),
    offline: isOfflineMode(),
    updateAvailable,
    applyingUpdate,
  });
  if (!controls.showUpdateButton) return;
  const button = document.querySelector<HTMLButtonElement>('#app-update-btn');
  if (!button) return;
  const modeButton = document.querySelector<HTMLElement>('#backup-status-btn, #offline-mode-btn');
  if (modeButton) modeButton.hidden = !controls.showModeControl;
  button.hidden = false;
  button.disabled = controls.updateDisabled;
  button.classList.toggle('is-busy', controls.updateDisabled);
  const icon = button.querySelector<HTMLSpanElement>('.backup-status-icon');
  if (icon) icon.innerHTML = controls.updateIcon === 'spinner' ? icons.spinner : icons.download;
  const label = button.querySelector<HTMLSpanElement>('.app-update-label');
  if (label) label.textContent = controls.updateLabel;
  const connectVersion = document.querySelector<HTMLElement>('#connect-version');
  if (connectVersion) connectVersion.hidden = true;
  button.title = controls.updateTitle;
  button.setAttribute('aria-label', controls.updateAriaLabel);
}

async function fetchLatestRelease(): Promise<string | null> {
  try {
    const response = await fetch(`./version.json?ts=${Date.now()}`, { cache: 'no-store' });
    if (!response.ok) return null;
    const data = (await response.json()) as { release?: unknown };
    return typeof data.release === 'string' && data.release ? data.release : null;
  } catch {
    return null;
  }
}

async function detectVersionMismatch(): Promise<'different' | 'same' | 'unknown'> {
  const latest = await fetchLatestRelease();
  const result = classifyUpdateAvailability(latest, APP_RELEASE, isTutorialMode());
  if (result === 'unavailable') return 'unknown';
  latestRelease = latest;
  if (result === 'available') {
    updateAvailable = true;
    renderUpdateButton();
    return 'different';
  }
  return 'same';
}

async function forceFreshReload(): Promise<void> {
  try {
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations().catch(() => []);
      await Promise.all(registrations.map((item) => item.unregister().catch(() => false)));
    }
  } catch {
    /* ignore service worker cleanup errors */
  }
  try {
    if (typeof caches !== 'undefined') {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key).catch(() => false)));
    }
  } catch {
    /* ignore cache cleanup errors */
  }
  const url = new URL(window.location.href);
  url.searchParams.set('_vsr_update', String(Date.now()));
  window.location.replace(url.toString());
}

export async function applyAppUpdate(): Promise<void> {
  if (isTutorialMode() || applyingUpdate || !updateAvailable) return;
  applyingUpdate = true;
  renderUpdateButton();
  const targetRelease = latestRelease ?? (await fetchLatestRelease()) ?? 'Latest version';
  storePendingUpdate({ from: APP_RELEASE, to: targetRelease });
  try {
    if (swUpdateReady && updateSW) {
      try {
        await updateSW(true);
        // Fallback if the controlling event does not trigger a reload.
        window.setTimeout(() => {
          window.location.reload();
        }, 1200);
        return;
      } catch (error) {
        console.error('Could not apply service worker update; forcing fresh reload', error);
      }
    }
    await forceFreshReload();
  } catch (error) {
    console.error('Could not apply app update', error);
    clearPendingUpdate();
    applyingUpdate = false;
    renderUpdateButton();
  }
}

function checkForUpdate(): void {
  if (applyingUpdate) return;
  if (registration) void registration.update().catch(() => undefined);
  void detectVersionMismatch();
}

function startUpdateWatchers(): void {
  if (watchersStarted) return;
  watchersStarted = true;
  if (checkTimer === undefined) {
    checkTimer = window.setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate();
  });
  window.addEventListener('online', checkForUpdate);
  void detectVersionMismatch();
}

/** Show the post-update animation immediately when a reload follows an update. */
export function showPendingUpdateAnimation(): void {
  if (isTutorialMode()) return;
  const pendingUpdate = readPendingUpdate();
  if (pendingUpdate) showUpdateAnimation(pendingUpdate);
}

export async function initAppUpdateHandler(): Promise<void> {
  if (isTutorialMode()) return;

  showPendingUpdateAnimation();

  document.querySelector<HTMLButtonElement>('#app-update-btn')?.addEventListener('click', () => {
    void applyAppUpdate();
  });

  window.addEventListener('vsr-drive-backup-completed', () => {
    if (!updateAvailable || applyingUpdate) return;
    window.setTimeout(() => {
      if (updateAvailable && !applyingUpdate) void applyAppUpdate();
    }, BACKUP_UPDATE_DELAY_MS);
  });

  if (!import.meta.env.PROD) return;
  startUpdateWatchers();

  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

  try {
    const { registerSW } = await import('virtual:pwa-register');
    updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        swUpdateReady = true;
        updateAvailable = true;
        renderUpdateButton();
      },
      onRegisteredSW(_swUrl, swRegistration) {
        registration = swRegistration;
        if (registration?.waiting) {
          swUpdateReady = true;
          updateAvailable = true;
          renderUpdateButton();
        }
        void detectVersionMismatch();
      },
      onRegisterError(error) {
        console.warn('Service worker registration failed', error);
      },
    });
  } catch (error) {
    console.warn('Could not initialise app update handler', error);
  }
}
