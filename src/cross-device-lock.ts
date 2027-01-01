import { DRIVE_AUTH_API_BASE } from './drive-config';
import { getDeviceId } from './device-id';
import {
  getDriveLocalSession,
  releaseDriveLeaseKeepalive,
  updateDriveLease,
  type DriveLeaseResult,
} from './google-drive';

// HTTP fallback intervals (used only when a WebSocket cannot be established).
export const CROSS_DEVICE_HEARTBEAT_MS = 3_000;
export const CROSS_DEVICE_POLL_MS = 2_000;
export const CROSS_DEVICE_SOCKET_HEARTBEAT_MS = 15_000;
export const CROSS_DEVICE_SOCKET_TIMEOUT_MS = 5_000;
const SOCKET_OPEN_TIMEOUT_MS = 5_000;
const SOCKET_UPGRADE_RETRY_MS = 60_000;
const SOCKET_READY_STATE_OPEN = 1;

interface SocketLeasePayload {
  type?: unknown;
  active?: unknown;
  locked?: unknown;
  released?: unknown;
  requestId?: unknown;
}

type LeaseState = 'idle' | 'active' | 'locked';
type LeaseTransport = 'none' | 'http' | 'socket';

let state: LeaseState = 'idle';
let transport: LeaseTransport = 'none';
let socket: WebSocket | null = null;
let socketOpenTimer: ReturnType<typeof setTimeout> | undefined;
let socketHeartbeatTimer: ReturnType<typeof setInterval> | undefined;
let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let acquireInFlight = false;
let takeoverBusy = false;
let takeoverError = '';
let overlay: HTMLDialogElement | null = null;
let lifecycleWatchersAttached = false;
let pageUnloading = false;
let lastSocketAttemptAt = 0;
let nextSocketRequestId = 0;
let waitingResolvers: Array<() => void> = [];
const pendingSocketRequests = new Map<
  string,
  { resolve: (payload: SocketLeasePayload | null) => void; timer: ReturnType<typeof setTimeout> }
>();

function dispatchWindowEvent(name: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(name));
}

function leaseState(): LeaseState {
  return state;
}

function renderOverlay(): void {
  if (!overlay) return;
  const button = overlay.querySelector<HTMLButtonElement>('#device-lock-takeover');
  const error = overlay.querySelector<HTMLParagraphElement>('#device-lock-error');
  if (button) {
    button.disabled = takeoverBusy;
    button.textContent = takeoverBusy ? 'Switching…' : 'Use this device instead';
  }
  if (error) {
    error.hidden = !takeoverError;
    error.textContent = takeoverError;
  }
}

function showLockOverlay(): void {
  if (typeof document === 'undefined') return;
  if (!overlay) {
    overlay = document.createElement('dialog');
    overlay.id = 'device-lock-dialog';
    overlay.className = 'device-lock-dialog';
    overlay.setAttribute('aria-labelledby', 'device-lock-title');
    overlay.innerHTML = `
      <section class="instance-blocked-card">
        <h1 id="device-lock-title">Active on another device</h1>
        <p>Vik’s Store Report is open on another device for this Google account. This device is locked to prevent conflicting backups.</p>
        <p class="instance-blocked-hint">It unlocks automatically when the other device closes, or you can switch here.</p>
        <button type="button" class="btn primary instance-blocked-action" id="device-lock-takeover">Use this device instead</button>
        <p class="form-error" id="device-lock-error" role="alert" hidden></p>
      </section>`;
    document.body.appendChild(overlay);
    overlay.addEventListener('cancel', (event) => event.preventDefault());
    overlay
      .querySelector<HTMLButtonElement>('#device-lock-takeover')
      ?.addEventListener('click', () => {
        void requestDeviceTakeover();
      });
  }
  if (!overlay.open) {
    if (typeof overlay.showModal === 'function') overlay.showModal();
    else overlay.setAttribute('open', '');
  }
  document.body.classList.add('modal-open');
  renderOverlay();
  const focusButton = (): void => {
    if (!takeoverBusy) {
      overlay?.querySelector<HTMLButtonElement>('#device-lock-takeover')?.focus();
    }
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusButton);
  else focusButton();
}

function hideLockOverlay(): void {
  if (overlay) {
    if (overlay.open && typeof overlay.close === 'function') overlay.close();
    overlay.remove();
  }
  overlay = null;
  takeoverBusy = false;
  takeoverError = '';
  if (typeof document !== 'undefined') {
    document.body.classList.toggle(
      'modal-open',
      Boolean(document.querySelector('dialog[open]')),
    );
  }
}

function stopHttpHeartbeat(): void {
  if (heartbeatTimer !== undefined) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  }
}

function stopPoll(): void {
  if (pollTimer !== undefined) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
}

function stopHttpTimers(): void {
  stopHttpHeartbeat();
  stopPoll();
}

function stopSocketHeartbeat(): void {
  if (socketHeartbeatTimer !== undefined) {
    clearInterval(socketHeartbeatTimer);
    socketHeartbeatTimer = undefined;
  }
}

function stopAllTimers(): void {
  stopHttpTimers();
  stopSocketHeartbeat();
}

function startHttpHeartbeat(): void {
  stopHttpHeartbeat();
  heartbeatTimer = setInterval(() => {
    void refreshActiveLease();
  }, CROSS_DEVICE_HEARTBEAT_MS);
}

function startPolling(): void {
  stopPoll();
  pollTimer = setInterval(() => {
    void pollWhileLocked();
  }, CROSS_DEVICE_POLL_MS);
}

function startSocketHeartbeat(): void {
  stopSocketHeartbeat();
  socketHeartbeatTimer = setInterval(() => {
    void socketHeartbeat();
  }, CROSS_DEVICE_SOCKET_HEARTBEAT_MS);
}

async function socketHeartbeat(): Promise<void> {
  if (state !== 'active') return;
  const ws = socket;
  if (!ws || ws.readyState !== SOCKET_READY_STATE_OPEN) return;
  const payload = await requestSocketAction('acquire');
  if (socket !== ws) return;
  if (!payload && leaseState() !== 'locked') {
    handleSocketLost(ws, true);
  }
}

function resolveWaiters(): void {
  const resolvers = waitingResolvers;
  waitingResolvers = [];
  for (const resolve of resolvers) resolve();
}

function attachLifecycleWatchers(): void {
  if (lifecycleWatchersAttached || typeof window === 'undefined') return;
  lifecycleWatchersAttached = true;
  const checkLeaseNow = (): void => {
    if (transport === 'socket' && socket && socket.readyState === SOCKET_READY_STATE_OPEN) {
      if (state === 'active' || state === 'locked') sendSocketAction('acquire');
    } else {
      if (state === 'active') void refreshActiveLease();
      else if (state === 'locked') void pollWhileLocked();
      if (state !== 'idle') trySocketUpgrade();
    }
  };
  window.addEventListener('focus', checkLeaseNow);
  window.addEventListener('online', checkLeaseNow);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkLeaseNow();
    });
  }
  window.addEventListener('pagehide', () => {
    pageUnloading = true;
    stopAllTimers();
    if (state === 'active') {
      if (transport === 'socket' && socket) {
        try {
          socket.close();
        } catch {
          /* ignore */
        }
      } else {
        releaseDriveLeaseKeepalive();
      }
    }
  });
}

function sendSocketAction(action: 'acquire' | 'takeover' | 'release'): boolean {
  const ws = socket;
  if (!ws || ws.readyState !== SOCKET_READY_STATE_OPEN) return false;
  try {
    ws.send(JSON.stringify({ action }));
    return true;
  } catch {
    return false;
  }
}

function requestSocketAction(
  action: 'acquire' | 'takeover' | 'release',
): Promise<SocketLeasePayload | null> {
  const ws = socket;
  if (!ws || ws.readyState !== SOCKET_READY_STATE_OPEN) return Promise.resolve(null);
  const id = `lease-${++nextSocketRequestId}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingSocketRequests.delete(id);
      resolve(null);
    }, CROSS_DEVICE_SOCKET_TIMEOUT_MS);
    pendingSocketRequests.set(id, { resolve, timer });
    try {
      ws.send(JSON.stringify({ action, requestId: id }));
    } catch {
      clearTimeout(timer);
      pendingSocketRequests.delete(id);
      resolve(null);
    }
  });
}

function resolvePendingSocketRequest(payload: SocketLeasePayload): void {
  const id = typeof payload.requestId === 'string' ? payload.requestId : '';
  if (!id) return;
  const pending = pendingSocketRequests.get(id);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingSocketRequests.delete(id);
  pending.resolve(payload);
}

function clearPendingSocketRequests(): void {
  for (const pending of pendingSocketRequests.values()) {
    clearTimeout(pending.timer);
    pending.resolve(null);
  }
  pendingSocketRequests.clear();
}

function closeLeaseSocket(): void {
  const ws = socket;
  socket = null;
  if (socketOpenTimer !== undefined) {
    clearTimeout(socketOpenTimer);
    socketOpenTimer = undefined;
  }
  stopSocketHeartbeat();
  clearPendingSocketRequests();
  if (ws) {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  }
}

function fallbackToHttp(): void {
  transport = 'http';
  if (state === 'active') {
    void refreshActiveLease();
    startHttpHeartbeat();
  } else if (state === 'locked') {
    startPolling();
    void pollWhileLocked();
  } else if (waitingResolvers.length > 0) {
    void attemptInitialAcquire();
  }
}

function handleSocketLost(ws: WebSocket, closeSocket: boolean): void {
  if (socket !== ws) return;
  socket = null;
  if (socketOpenTimer !== undefined) {
    clearTimeout(socketOpenTimer);
    socketOpenTimer = undefined;
  }
  stopSocketHeartbeat();
  clearPendingSocketRequests();
  if (closeSocket) {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  }
  if (pageUnloading) return;
  fallbackToHttp();
}

async function requestInitialSocketLease(ws: WebSocket): Promise<void> {
  const payload = await requestSocketAction('acquire');
  if (socket !== ws) return;
  if (!payload && leaseState() !== 'locked') handleSocketLost(ws, true);
}

function openLeaseSocket(): boolean {
  if (socket || typeof WebSocket === 'undefined') return false;
  lastSocketAttemptAt = Date.now();
  let ws: WebSocket;
  try {
    const base = DRIVE_AUTH_API_BASE.replace(/^http/, 'ws');
    const url = `${base}/lease/socket?device=${encodeURIComponent(getDeviceId())}`;
    const localSession = getDriveLocalSession();
    ws = localSession
      ? new WebSocket(url, ['vsr-session', localSession])
      : new WebSocket(url);
  } catch {
    return false;
  }
  socket = ws;
  pageUnloading = false;
  socketOpenTimer = setTimeout(() => {
    if (socket !== ws || ws.readyState === SOCKET_READY_STATE_OPEN) return;
    handleSocketLost(ws, true);
  }, SOCKET_OPEN_TIMEOUT_MS);
  ws.onopen = () => {
    if (socket !== ws) return;
    if (socketOpenTimer !== undefined) {
      clearTimeout(socketOpenTimer);
      socketOpenTimer = undefined;
    }
    transport = 'socket';
    stopHttpTimers();
    startSocketHeartbeat();
    void requestInitialSocketLease(ws);
  };
  ws.onmessage = (event) => {
    if (socket !== ws) return;
    handleSocketMessage(event.data);
  };
  ws.onerror = () => {
    handleSocketLost(ws, true);
  };
  ws.onclose = () => {
    handleSocketLost(ws, false);
  };
  return true;
}

function trySocketUpgrade(): void {
  if (socket || state === 'idle') return;
  if (Date.now() - lastSocketAttemptAt < SOCKET_UPGRADE_RETRY_MS) return;
  openLeaseSocket();
}

function handleSocketMessage(raw: unknown): void {
  let payload: SocketLeasePayload | null;
  try {
    payload = JSON.parse(typeof raw === 'string' ? raw : String(raw)) as SocketLeasePayload;
  } catch {
    return;
  }
  if (!payload || payload.type !== 'lease') return;
  resolvePendingSocketRequest(payload);
  if (payload.active === true) {
    if (state === 'active' && transport === 'socket') return;
    enterActiveState();
    return;
  }
  if (payload.locked === true) {
    if (state === 'locked' && transport === 'socket') return;
    enterLockedState();
    return;
  }
  if (payload.released === true) {
    clearPendingSocketRequests();
    if (transport === 'socket' && socket && socket.readyState === SOCKET_READY_STATE_OPEN) {
      if (state === 'active' || state === 'locked') sendSocketAction('acquire');
    } else if (transport === 'http' && state === 'locked') {
      void pollWhileLocked();
    }
  }
}

function enterActiveState(): void {
  const wasLocked = state === 'locked';
  stopPoll();
  stopHttpHeartbeat();
  hideLockOverlay();
  state = 'active';
  attachLifecycleWatchers();
  if (transport === 'socket' && socket && socket.readyState === SOCKET_READY_STATE_OPEN) {
    startSocketHeartbeat();
  } else if (transport === 'http') {
    startHttpHeartbeat();
  }
  resolveWaiters();
  if (wasLocked) dispatchWindowEvent('vsr-device-unlocked');
}

function enterIdleState(): void {
  const wasLocked = state === 'locked';
  stopAllTimers();
  clearPendingSocketRequests();
  state = 'idle';
  hideLockOverlay();
  resolveWaiters();
  if (wasLocked) dispatchWindowEvent('vsr-device-unlocked');
}

function enterLockedState(): void {
  stopHttpHeartbeat();
  stopSocketHeartbeat();
  clearPendingSocketRequests();
  state = 'locked';
  takeoverBusy = false;
  takeoverError = '';
  attachLifecycleWatchers();
  showLockOverlay();
  if (transport === 'http') startPolling();
  else stopPoll();
  dispatchWindowEvent('vsr-device-locked');
}

function applyLeaseResult(result: DriveLeaseResult | null, allowFailOpen: boolean): void {
  if (state === 'locked') {
    if (result && result.supported && result.active) enterActiveState();
    else if (result && !result.supported) enterIdleState();
    return;
  }
  if (result === null) {
    if (allowFailOpen && state === 'idle') enterIdleState();
    return;
  }
  if (!result.supported) {
    enterIdleState();
    return;
  }
  if (result.active) {
    if (state !== 'active') enterActiveState();
    return;
  }
  if (result.locked) enterLockedState();
}

async function refreshActiveLease(): Promise<void> {
  if (state !== 'active') return;
  const result = await updateDriveLease('acquire');
  if (leaseState() !== 'active') return;
  applyLeaseResult(result, false);
}

async function pollWhileLocked(): Promise<void> {
  if (state !== 'locked' || takeoverBusy || acquireInFlight) return;
  acquireInFlight = true;
  try {
    const result = await updateDriveLease('acquire');
    if (leaseState() !== 'locked') return;
    if (result && result.supported && result.active) enterActiveState();
    else if (result && !result.supported) enterIdleState();
  } finally {
    acquireInFlight = false;
  }
}

async function attemptInitialAcquire(): Promise<void> {
  if (acquireInFlight) return;
  acquireInFlight = true;
  transport = 'http';
  try {
    const result = await updateDriveLease('acquire');
    applyLeaseResult(result, true);
  } finally {
    acquireInFlight = false;
  }
}

/**
 * Acquire the active-device lease before bootstrapping.
 * Uses a push WebSocket when available and falls back to HTTP polling.
 */
export function acquireCrossDeviceAccess(): Promise<void> {
  if (state === 'active') return Promise.resolve();
  return new Promise<void>((resolve) => {
    waitingResolvers.push(resolve);
    if (socket && socket.readyState === SOCKET_READY_STATE_OPEN) {
      sendSocketAction('acquire');
      return;
    }
    if (!socket && openLeaseSocket()) return;
    transport = 'http';
    void attemptInitialAcquire();
  });
}

/** Verify/renew the lease immediately before an upload or after reconnecting. */
export async function ensureActiveCrossDeviceLease(): Promise<boolean> {
  if (state === 'locked') return false;
  if (transport === 'socket' && socket && socket.readyState === SOCKET_READY_STATE_OPEN) {
    if (state !== 'active') return leaseState() !== 'locked';
    const ws = socket;
    const payload = await requestSocketAction('acquire');
    if (leaseState() === 'locked') return false;
    if (payload && payload.active === true && payload.locked !== true) return true;
    if (socket === ws) handleSocketLost(ws, true);
    if (leaseState() === 'locked') return false;
  }
  const result = await updateDriveLease('acquire');
  if (result === null) {
    // Keep working offline-style; Drive revision conflict checks still protect uploads.
    return leaseState() !== 'locked';
  }
  applyLeaseResult(result, true);
  return leaseState() !== 'locked';
}

export async function requestDeviceTakeover(): Promise<boolean> {
  if (takeoverBusy || state !== 'locked') return false;
  takeoverBusy = true;
  takeoverError = '';
  renderOverlay();
  const result = await updateDriveLease('takeover');
  takeoverBusy = false;
  if (leaseState() === 'active') return true;
  if (result && result.supported && result.active) {
    enterActiveState();
    return true;
  }
  takeoverError =
    result && result.supported
      ? 'The other device still holds the lock. Try again.'
      : 'Could not switch devices. Check your connection and try again.';
  renderOverlay();
  return false;
}

export async function releaseCrossDeviceLease(): Promise<void> {
  const wasActive = state === 'active';
  stopAllTimers();
  closeLeaseSocket();
  state = 'idle';
  transport = 'none';
  hideLockOverlay();
  resolveWaiters();
  if (wasActive) await updateDriveLease('release');
}

export function isCrossDeviceLocked(): boolean {
  return state === 'locked';
}

export function isCrossDeviceLeaseActive(): boolean {
  return state === 'active';
}

/** Used only by tests to reset module state. */
export function resetCrossDeviceLockForTests(): void {
  stopAllTimers();
  closeLeaseSocket();
  state = 'idle';
  transport = 'none';
  acquireInFlight = false;
  takeoverBusy = false;
  takeoverError = '';
  overlay = null;
  waitingResolvers = [];
  lifecycleWatchersAttached = false;
  pageUnloading = false;
  lastSocketAttemptAt = 0;
  if (typeof document !== 'undefined') {
    document.querySelector('#device-lock-dialog')?.remove();
  }
}
