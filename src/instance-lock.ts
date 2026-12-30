const INSTANCE_LOCK_NAME = 'vsr-primary-instance';
const LEASE_KEY = 'vsr:app-instance-lease';
const LEASE_TTL_MS = 30_000;
const HEARTBEAT_MS = 5_000;
const LEASE_POLL_MS = 1_000;

interface LockManagerLike {
  request(
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: unknown | null) => void | Promise<void>,
  ): Promise<void>;
}

interface Lease {
  owner: string;
  expiresAt: number;
}

function readLease(): Lease | null {
  try {
    const raw = localStorage.getItem(LEASE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<Lease> | null;
    if (
      !value ||
      typeof value.owner !== 'string' ||
      typeof value.expiresAt !== 'number' ||
      !Number.isFinite(value.expiresAt)
    ) {
      return null;
    }
    return { owner: value.owner, expiresAt: value.expiresAt };
  } catch {
    return null;
  }
}

function writeLease(owner: string): void {
  try {
    const lease: Lease = { owner, expiresAt: Date.now() + LEASE_TTL_MS };
    localStorage.setItem(LEASE_KEY, JSON.stringify(lease));
  } catch {
    /* ignore blocked storage */
  }
}

function acquireLease(onWaiting: () => void): Promise<() => void> {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return Promise.resolve(() => undefined);
  }
  const owner = `instance-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  const tryAcquire = (): boolean => {
    const current = readLease();
    const now = Date.now();
    if (current && current.owner !== owner && current.expiresAt > now) return false;
    writeLease(owner);
    return readLease()?.owner === owner;
  };

  const waitForLease = (): Promise<void> =>
    new Promise((resolve) => {
      const poll = (): void => {
        if (tryAcquire()) {
          resolve();
          return;
        }
        window.setTimeout(poll, LEASE_POLL_MS);
      };
      poll();
    });

  return (async () => {
    if (!tryAcquire()) {
      onWaiting();
      await waitForLease();
    }
    const heartbeat = window.setInterval(() => {
      if (readLease()?.owner === owner) writeLease(owner);
    }, HEARTBEAT_MS);
    const release = (): void => {
      window.clearInterval(heartbeat);
      if (readLease()?.owner === owner) {
        try {
          localStorage.removeItem(LEASE_KEY);
        } catch {
          /* ignore blocked storage */
        }
      }
    };
    window.addEventListener('pagehide', release, { once: true });
    return release;
  })();
}

/**
 * Claim the single active writer slot for this origin.
 *
 * Uses the Web Locks API when available; otherwise falls back to a localStorage
 * lease. If another tab currently holds the lock, `onWaiting` is called and
 * this promise resolves only after the other tab closes/releases it.
 */
export async function acquireInstanceLock(onWaiting: () => void): Promise<() => void> {
  const locks =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { locks?: LockManagerLike }).locks
      : undefined;

  if (locks) {
    const requestLock = (
      ifAvailable: boolean,
    ): Promise<{ acquired: boolean; release: () => void }> =>
      new Promise((resolve, reject) => {
        try {
          const request = locks.request(
            INSTANCE_LOCK_NAME,
            ifAvailable ? { ifAvailable: true } : {},
            (lock) => {
              if (!lock) {
                resolve({ acquired: false, release: () => undefined });
                return;
              }
              let releaseHold: () => void = () => undefined;
              const held = new Promise<void>((resolveHold) => {
                releaseHold = resolveHold;
              });
              resolve({ acquired: true, release: () => releaseHold() });
              return held;
            },
          );
          Promise.resolve(request).catch(reject);
        } catch (error) {
          reject(error);
        }
      });

    try {
      const first = await requestLock(true);
      if (first.acquired) return first.release;
      onWaiting();
      const second = await requestLock(false);
      return second.release;
    } catch {
      // Web Locks may be blocked in some contexts; fall back to the storage lease.
    }
  }

  return acquireLease(onWaiting);
}
