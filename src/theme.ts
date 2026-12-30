import type { ThemePreference } from './types';

const darkQuery =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

/** Apply light/dark/system appearance by resolving and setting the document theme. */
export function applyTheme(preference: ThemePreference): void {
  const resolved: 'light' | 'dark' =
    preference === 'system' ? (darkQuery?.matches ? 'dark' : 'light') : preference;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = resolved === 'dark' ? '#12100f' : '#f5f3f0';
}

/** Re-apply the theme when the device switches appearance while "system" is selected. */
export function watchSystemTheme(getPreference: () => ThemePreference): void {
  if (!darkQuery?.addEventListener) return;
  darkQuery.addEventListener('change', () => {
    if (getPreference() === 'system') applyTheme('system');
  });
}
