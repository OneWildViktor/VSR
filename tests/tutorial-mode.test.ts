import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { deleteReceipts, getReceipt, getReceipts, putReceipt } from '../src/database';
import {
  clearTutorialMode,
  exitTutorial,
  isTutorialMode,
  startTutorial,
} from '../src/tutorial-mode';

const TUTORIAL_STORAGE_KEY = 'vsr:tutorial:active';

function createStorage() {
  const values = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      values.set(key, value);
    },
    removeItem(key: string): void {
      values.delete(key);
    },
  };
}

function stubBrowser(search = '') {
  const storage = createStorage();
  const assign = vi.fn();
  const replaceState = vi.fn();
  const location = {
    search,
    pathname: '/app/index.html',
    hash: '',
    href: 'https://example.test/app/index.html',
    assign,
  };
  vi.stubGlobal('sessionStorage', storage);
  vi.stubGlobal('window', { location });
  vi.stubGlobal('history', { replaceState });
  return { storage, assign, replaceState };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('tutorial mode flag', () => {
  it('disables tutorial mode in production builds while keeping the source', () => {
    const source = readFileSync(new URL('../src/tutorial-mode.ts', import.meta.url), 'utf8');
    expect(source).toContain('const TUTORIAL_ENABLED = !import.meta.env.PROD;');
    expect(source).toContain('if (!TUTORIAL_ENABLED) return false;');
    expect(source).toContain('if (!TUTORIAL_ENABLED) return;');
  });

  it('clears a stale session flag without navigating', () => {
    const { storage, assign } = stubBrowser();
    storage.setItem(TUTORIAL_STORAGE_KEY, '1');
    expect(isTutorialMode()).toBe(true);

    clearTutorialMode();

    expect(storage.getItem(TUTORIAL_STORAGE_KEY)).toBeNull();
    expect(isTutorialMode()).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });

  it('starts tutorial mode with the query flag and session flag set', () => {
    const { storage, assign } = stubBrowser();

    startTutorial();

    expect(storage.getItem(TUTORIAL_STORAGE_KEY)).toBe('1');
    expect(assign).toHaveBeenCalledWith(
      'https://example.test/app/index.html?tutorial=1',
    );
  });

  it('exits tutorial mode by clearing the flag and returning to connect', () => {
    const { storage, assign } = stubBrowser();
    storage.setItem(TUTORIAL_STORAGE_KEY, '1');

    exitTutorial();

    expect(storage.getItem(TUTORIAL_STORAGE_KEY)).toBeNull();
    expect(assign).toHaveBeenCalledWith('https://example.test/app/connect.html');
  });

  it('activates from the tutorial query parameter and removes it from the URL', () => {
    const { storage, replaceState } = stubBrowser('?tutorial=1&keep=yes');

    expect(isTutorialMode()).toBe(true);

    expect(storage.getItem(TUTORIAL_STORAGE_KEY)).toBe('1');
    expect(replaceState).toHaveBeenCalledWith(null, '', '/app/index.html?keep=yes');
  });
});

describe('tutorial receipt bridge', () => {
  it('lazily loads in-memory receipts only when tutorial mode is active', async () => {
    const { storage } = stubBrowser();
    storage.setItem(TUTORIAL_STORAGE_KEY, '1');
    const record = {
      id: 'tutorial-test-receipt',
      dataUrl: 'data:image/jpeg;base64,AA==',
      name: 'tutorial-test.jpg',
      createdAt: '2026-12-30T12:00:00.000Z',
    };

    await putReceipt(record);
    expect(await getReceipt(record.id)).toEqual(record);
    expect((await getReceipts([record.id])).get(record.id)).toEqual(record);

    await deleteReceipts([record.id]);
    expect(await getReceipt(record.id)).toBeUndefined();
  });
});
