import { icons } from './icons';
import { isTutorialMode } from './tutorial-mode';
import { APP_RELEASE } from './version';

const UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;
const BACKUP_UPDATE_DELAY_MS = 900;

let updateSW: ((reloadPage?: boolean) => Promise<void>) | null = null;
let updateAvailable = false;
let swUpdateReady = false;
let applyingUpdate = false;
let registration: ServiceWorkerRegistration | undefined;
let checkTimer: number | undefined;
let watchersStarted = false;

function renderUpdateButton(): void {
  if (!updateAvailable || isTutorialMode()) return;
  const button = document.querySelector<HTMLButtonElement>('#app-update-btn');
  if (!button) return;
  const modeButton = document.querySelector<HTMLElement>('#backup-status-btn, #offline-mode-btn');
  if (modeButton) modeButton.hidden = true;
  button.hidden = false;
  button.disabled = applyingUpdate;
  button.classList.toggle('is-busy', applyingUpdate);
  const icon = button.querySelector<HTMLSpanElement>('.backup-status-icon');
  if (icon) icon.innerHTML = applyingUpdate ? icons.spinner : icons.download;
  const label = button.querySelector<HTMLSpanElement>('.app-update-label');
  if (label) label.textContent = applyingUpdate ? 'Updating…' : 'Update available';
  button.title = applyingUpdate ? 'Updating…' : 'App Update — click to install';
  button.setAttribute(
    'aria-label',
    applyingUpdate ? 'Updating app' : 'App update available. Update now.',
  );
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
  if (!latest) return 'unknown';
  if (latest !== APP_RELEASE) {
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
    applyingUpdate = false;
    renderUpdateButton();
  }
}

function checkForUpdate(): void {
  if (applyingUpdate) return;
  if (registration) void registration.update().catch(() => undefined);
  void detectVersionMismatch();
}

export type AppUpdateCheckResult = 'available' | 'up-to-date' | 'unavailable';

export async function checkForAppUpdate(): Promise<AppUpdateCheckResult> {
  if (isTutorialMode()) return 'unavailable';
  if (updateAvailable || registration?.waiting) {
    updateAvailable = true;
    renderUpdateButton();
    return 'available';
  }
  if (applyingUpdate) return 'unavailable';
  let registrationChecked = false;
  if (registration) {
    try {
      await registration.update();
      registrationChecked = true;
    } catch {
      /* fall through to version.json */
    }
    if (updateAvailable || registration.waiting) {
      updateAvailable = true;
      renderUpdateButton();
      return 'available';
    }
  }
  const versionState = await detectVersionMismatch();
  if (versionState === 'different') return 'available';
  const installing = registration?.installing;
  if (registration && installing) {
    return new Promise<AppUpdateCheckResult>((resolve) => {
      let settled = false;
      const finish = (result: AppUpdateCheckResult): void => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        installing.removeEventListener('statechange', onStateChange);
        resolve(result);
      };
      const onStateChange = (): void => {
        if (installing.state === 'installed' || installing.state === 'activated') {
          swUpdateReady = true;
          updateAvailable = true;
          renderUpdateButton();
          finish('available');
        } else if (installing.state === 'redundant') {
          finish('up-to-date');
        }
      };
      const timer = window.setTimeout(() => {
        finish(updateAvailable ? 'available' : 'up-to-date');
      }, 8000);
      installing.addEventListener('statechange', onStateChange);
      onStateChange();
    });
  }
  if (registrationChecked || versionState === 'same') return 'up-to-date';
  return 'unavailable';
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

export async function initAppUpdateHandler(): Promise<void> {
  if (isTutorialMode()) return;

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
