import { addDays, startOfWeek, toISODate } from './dates';

const TUTORIAL_STORAGE_KEY = 'vsr:tutorial:active';
const TUTORIAL_QUERY_KEY = 'tutorial';
/** Tutorial mode is kept for offline polish but disabled in production builds. */
const TUTORIAL_ENABLED = !import.meta.env.PROD;

let tutorialEditingUnlocked = false;

/** After the guided report is generated, sample data becomes editable in memory only. */
export function unlockTutorialEditing(): void {
  tutorialEditingUnlocked = true;
}

export function isTutorialEditingUnlocked(): boolean {
  return tutorialEditingUnlocked;
}

export const TUTORIAL_SETUP_VALUES = {
  storeName: 'Riverside Books & Coffee',
  managerName: 'Vikram Patel',
  pdfPassword: '1234',
  g4sEnabled: true,
} as const;

/** The first day of the tutorial's current sample week (Monday-based). */
export function tutorialWeekStart(now = new Date()): string {
  return startOfWeek(toISODate(now), 1);
}

/** Sunday of the tutorial's current sample week — the day missing takings. */
export function tutorialMissingDate(now = new Date()): string {
  return addDays(tutorialWeekStart(now), 6);
}

export function isTutorialMode(): boolean {
  if (!TUTORIAL_ENABLED) return false;
  try {
    if (window.location.search) {
      const params = new URLSearchParams(window.location.search);
      if (params.get(TUTORIAL_QUERY_KEY) === '1') {
        sessionStorage.setItem(TUTORIAL_STORAGE_KEY, '1');
        params.delete(TUTORIAL_QUERY_KEY);
        const query = params.toString();
        history.replaceState(
          null,
          '',
          `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
        );
        return true;
      }
    }
  } catch {
    /* ignore blocked storage or history */
  }
  try {
    return sessionStorage.getItem(TUTORIAL_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function startTutorial(): void {
  if (!TUTORIAL_ENABLED) return;
  try {
    sessionStorage.setItem(TUTORIAL_STORAGE_KEY, '1');
  } catch {
    /* ignore blocked storage */
  }
  const target = new URL('./index.html', window.location.href);
  target.searchParams.set(TUTORIAL_QUERY_KEY, '1');
  window.location.assign(target.toString());
}

/** Clear the tutorial session flag without navigating away. */
export function clearTutorialMode(): void {
  try {
    sessionStorage.removeItem(TUTORIAL_STORAGE_KEY);
  } catch {
    /* ignore blocked storage */
  }
}

export function exitTutorial(): void {
  clearTutorialMode();
  window.location.assign(new URL('./connect.html', window.location.href).toString());
}
