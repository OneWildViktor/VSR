const DEVICE_ID_KEY = 'vsr:device-id';
const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{16,80}$/;

let memoryDeviceId = '';

function generateDeviceId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through to random string */
  }
  const random = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  return `dev-${Date.now().toString(36)}-${random}`;
}

/** Stable random identifier for this browser profile; used only for device-presence coordination. */
export function getDeviceId(): string {
  if (memoryDeviceId) return memoryDeviceId;
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = localStorage.getItem(DEVICE_ID_KEY);
      if (stored && DEVICE_ID_PATTERN.test(stored)) {
        memoryDeviceId = stored;
        return stored;
      }
    }
  } catch {
    /* ignore blocked storage */
  }
  const id = generateDeviceId();
  memoryDeviceId = id;
  try {
    localStorage.setItem(DEVICE_ID_KEY, id);
  } catch {
    /* ignore blocked storage */
  }
  return id;
}

/** Used only by tests to reset the in-memory device id. */
export function resetDeviceIdForTests(): void {
  memoryDeviceId = '';
}
