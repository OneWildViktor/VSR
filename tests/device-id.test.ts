import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDeviceId, resetDeviceIdForTests } from '../src/device-id';

afterEach(() => {
  resetDeviceIdForTests();
  vi.unstubAllGlobals();
});

describe('device identity', () => {
  it('creates, persists and reuses a valid random device id', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    });

    const first = getDeviceId();
    expect(first).toMatch(/^[A-Za-z0-9_-]{16,80}$/);
    expect(store.get('vsr:device-id')).toBe(first);
    expect(getDeviceId()).toBe(first);

    resetDeviceIdForTests();
    expect(getDeviceId()).toBe(first);
  });

  it('generates a fresh id when stored value is invalid', () => {
    const store = new Map<string, string>([['vsr:device-id', 'bad id']]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    });

    const id = getDeviceId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{16,80}$/);
    expect(store.get('vsr:device-id')).toBe(id);
  });
});
