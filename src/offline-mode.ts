const OFFLINE_MODE_KEY = 'vsr:offline-mode';

/** True when the user chose to run the app without Google Drive. */
export function isOfflineMode(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(OFFLINE_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

export function enableOfflineMode(): void {
  try {
    localStorage.setItem(OFFLINE_MODE_KEY, '1');
  } catch {
    /* ignore blocked storage */
  }
}

export function clearOfflineMode(): void {
  try {
    localStorage.removeItem(OFFLINE_MODE_KEY);
  } catch {
    /* ignore blocked storage */
  }
}
