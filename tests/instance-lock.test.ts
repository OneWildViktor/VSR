import { afterEach, describe, expect, it, vi } from 'vitest';
import { acquireInstanceLock } from '../src/instance-lock';

interface TestLock {
  name: string;
  mode: string;
}

function createLockManager(): {
  request: (
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: TestLock | null) => void | Promise<void>,
  ) => Promise<void>;
} {
  const held = new Set<string>();
  const waiters = new Map<string, Array<() => void>>();

  const request = (
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: TestLock | null) => void | Promise<void>,
  ): Promise<void> =>
    new Promise<void>((resolveOuter) => {
      const grant = (): void => {
        held.add(name);
        const lock: TestLock = { name, mode: 'exclusive' };
        Promise.resolve(callback(lock)).finally(() => {
          held.delete(name);
          resolveOuter();
          waiters.get(name)?.shift()?.();
        });
      };

      if (!held.has(name)) {
        grant();
        return;
      }
      if (options.ifAvailable) {
        Promise.resolve(callback(null)).finally(() => resolveOuter());
        return;
      }
      const queue = waiters.get(name) ?? [];
      queue.push(grant);
      waiters.set(name, queue);
    });

  return { request };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('single-instance lock', () => {
  it('blocks a second tab with Web Locks until the first releases', async () => {
    const locks = createLockManager();
    vi.stubGlobal('navigator', { locks });

    const waitFirst = vi.fn();
    const releaseFirst = await acquireInstanceLock(waitFirst);
    expect(waitFirst).not.toHaveBeenCalled();

    const waitSecond = vi.fn();
    let secondRelease: (() => void) | null = null;
    const second = acquireInstanceLock(waitSecond).then((release) => {
      secondRelease = release;
      return release;
    });

    await Promise.resolve();
    expect(waitSecond).toHaveBeenCalledTimes(1);
    expect(secondRelease).toBeNull();

    releaseFirst();
    const release = await second;
    expect(secondRelease).not.toBeNull();
    release();
  });

  it('falls back to a localStorage lease when Web Locks is unavailable', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T10:00:00.000Z'));
    vi.stubGlobal('navigator', {});

    const store = new Map<string, string>([
      [
        'vsr:app-instance-lease',
        JSON.stringify({ owner: 'other-tab', expiresAt: Date.now() + 30_000 }),
      ],
    ]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    });
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      addEventListener: vi.fn(),
    });

    const onWaiting = vi.fn();
    let released = false;
    const pending = acquireInstanceLock(onWaiting).then((release) => {
      released = true;
      return release;
    });

    expect(onWaiting).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(released).toBe(false);

    await vi.advanceTimersByTimeAsync(2_000);
    const release = await pending;
    expect(released).toBe(true);
    expect(JSON.parse(store.get('vsr:app-instance-lease') ?? '{}').owner).toMatch(/^instance-/);

    release();
    expect(store.has('vsr:app-instance-lease')).toBe(false);
  });
});
