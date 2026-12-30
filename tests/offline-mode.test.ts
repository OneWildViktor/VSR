import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearOfflineMode, enableOfflineMode, isOfflineMode } from '../src/offline-mode';

function stubStorage() {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem(key: string): string | null {
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      values.set(key, value);
    },
    removeItem(key: string): void {
      values.delete(key);
    },
  });
  return values;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('offline mode flag', () => {
  it('persists and clears the offline mode preference', () => {
    const values = stubStorage();
    expect(isOfflineMode()).toBe(false);

    enableOfflineMode();
    expect(isOfflineMode()).toBe(true);
    expect(values.get('vsr:offline-mode')).toBe('1');

    clearOfflineMode();
    expect(isOfflineMode()).toBe(false);
    expect(values.has('vsr:offline-mode')).toBe(false);
  });

  it('treats blocked or missing storage as offline mode off', () => {
    vi.stubGlobal('localStorage', {
      getItem() {
        throw new Error('blocked');
      },
    });
    expect(isOfflineMode()).toBe(false);
    expect(() => enableOfflineMode()).not.toThrow();
    expect(() => clearOfflineMode()).not.toThrow();
  });
});
