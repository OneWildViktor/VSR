import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  updateDriveLease: vi.fn(),
  releaseDriveLeaseKeepalive: vi.fn(),
  getDriveLocalSession: vi.fn(() => ''),
}));

vi.mock('../src/google-drive', () => ({
  updateDriveLease: mocks.updateDriveLease,
  releaseDriveLeaseKeepalive: mocks.releaseDriveLeaseKeepalive,
  getDriveLocalSession: mocks.getDriveLocalSession,
}));

import {
  CROSS_DEVICE_HEARTBEAT_MS,
  CROSS_DEVICE_POLL_MS,
  CROSS_DEVICE_SOCKET_HEARTBEAT_MS,
  CROSS_DEVICE_SOCKET_TIMEOUT_MS,
  acquireCrossDeviceAccess,
  ensureActiveCrossDeviceLease,
  isCrossDeviceLeaseActive,
  isCrossDeviceLocked,
  releaseCrossDeviceLease,
  requestDeviceTakeover,
  resetCrossDeviceLockForTests,
} from '../src/cross-device-lock';

class FakeLeaseSocket {
  static instances: FakeLeaseSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  url: string;
  protocols: string | string[] | undefined;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
    FakeLeaseSocket.instances.push(this);
  }

  open(): void {
    this.readyState = FakeLeaseSocket.OPEN;
    this.onopen?.();
  }

  receive(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  send(message: string): void {
    this.sent.push(message);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  FakeLeaseSocket.instances = [];
  mocks.getDriveLocalSession.mockReturnValue('');
  resetCrossDeviceLockForTests();
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  });
  vi.stubGlobal('WebSocket', undefined);
  vi.stubGlobal(
    'CustomEvent',
    class CustomEvent {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
  );
});

afterEach(() => {
  resetCrossDeviceLockForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('cross-device lock', () => {
  it('acquires the active lease and releases it when asked', async () => {
    mocks.updateDriveLease.mockResolvedValue({
      supported: true,
      active: true,
      locked: false,
      expiresAt: 1000,
    });

    await acquireCrossDeviceAccess();
    expect(isCrossDeviceLeaseActive()).toBe(true);
    expect(isCrossDeviceLocked()).toBe(false);
    expect(mocks.updateDriveLease).toHaveBeenCalledWith('acquire');

    await releaseCrossDeviceLease();
    expect(isCrossDeviceLeaseActive()).toBe(false);
    expect(mocks.updateDriveLease).toHaveBeenLastCalledWith('release');
  });

  it('keeps bootstrap waiting while locked and unlocks after takeover', async () => {
    mocks.updateDriveLease.mockImplementation(async (action: string) =>
      action === 'takeover'
        ? { supported: true, active: true, locked: false, expiresAt: 1000 }
        : { supported: true, active: false, locked: true, expiresAt: 1000 },
    );

    let ready = false;
    const access = acquireCrossDeviceAccess().then(() => {
      ready = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(isCrossDeviceLocked()).toBe(true);
    expect(ready).toBe(false);

    await expect(requestDeviceTakeover()).resolves.toBe(true);
    await access;
    expect(ready).toBe(true);
    expect(isCrossDeviceLeaseActive()).toBe(true);
    expect(isCrossDeviceLocked()).toBe(false);
  });

  it('locks when a heartbeat detects another device took over, then unlocks on poll', async () => {
    mocks.updateDriveLease
      .mockResolvedValueOnce({ supported: true, active: true, locked: false, expiresAt: 1000 })
      .mockResolvedValueOnce({ supported: true, active: false, locked: true, expiresAt: 1000 })
      .mockResolvedValueOnce({ supported: true, active: true, locked: false, expiresAt: 2000 });

    await acquireCrossDeviceAccess();
    expect(isCrossDeviceLeaseActive()).toBe(true);

    await vi.advanceTimersByTimeAsync(CROSS_DEVICE_HEARTBEAT_MS);
    expect(isCrossDeviceLocked()).toBe(true);
    expect(isCrossDeviceLeaseActive()).toBe(false);

    await vi.advanceTimersByTimeAsync(CROSS_DEVICE_POLL_MS);
    expect(isCrossDeviceLocked()).toBe(false);
    expect(isCrossDeviceLeaseActive()).toBe(true);
  });

  it('fails open when the Worker cannot be reached', async () => {
    mocks.updateDriveLease.mockResolvedValue(null);
    await acquireCrossDeviceAccess();
    expect(isCrossDeviceLocked()).toBe(false);
    await expect(ensureActiveCrossDeviceLease()).resolves.toBe(true);
  });

  it('uses a WebSocket for instant lease updates and low-frequency heartbeats', async () => {
    vi.stubGlobal('WebSocket', FakeLeaseSocket);
    mocks.getDriveLocalSession.mockReturnValue('socket-session-1234567890');
    mocks.updateDriveLease.mockResolvedValue({
      supported: true,
      active: true,
      locked: false,
      expiresAt: 1000,
    });

    let ready = false;
    const access = acquireCrossDeviceAccess().then(() => {
      ready = true;
    });
    const ws = FakeLeaseSocket.instances[0];
    expect(ws).toBeTruthy();
    expect(ws.url).toContain('/lease/socket?device=');
    expect(ws.protocols).toEqual(['vsr-session', 'socket-session-1234567890']);

    ws.open();
    const initial = JSON.parse(ws.sent[0]) as { action: string; requestId: string };
    expect(initial.action).toBe('acquire');
    ws.receive({
      type: 'lease',
      active: true,
      locked: false,
      expiresAt: 1000,
      requestId: initial.requestId,
    });
    await access;
    expect(ready).toBe(true);
    expect(isCrossDeviceLeaseActive()).toBe(true);
    expect(mocks.updateDriveLease).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(CROSS_DEVICE_SOCKET_HEARTBEAT_MS);
    expect(ws.sent).toHaveLength(2);
    const heartbeat = JSON.parse(ws.sent[1]) as { action: string; requestId: string };
    expect(heartbeat.action).toBe('acquire');
    ws.receive({
      type: 'lease',
      active: true,
      locked: false,
      expiresAt: 2000,
      requestId: heartbeat.requestId,
    });

    ws.receive({ type: 'lease', active: false, locked: true, expiresAt: 2000 });
    expect(isCrossDeviceLocked()).toBe(true);
    expect(isCrossDeviceLeaseActive()).toBe(false);
    const sentWhileLocked = ws.sent.length;
    await vi.advanceTimersByTimeAsync(CROSS_DEVICE_POLL_MS * 5);
    expect(ws.sent.length).toBe(sentWhileLocked);
    expect(mocks.updateDriveLease).not.toHaveBeenCalled();

    ws.receive({ type: 'lease', released: true, active: false, locked: false });
    expect(ws.sent.length).toBe(sentWhileLocked + 1);
    expect((JSON.parse(ws.sent.at(-1) ?? '{}') as { action?: string }).action).toBe('acquire');
    ws.receive({ type: 'lease', active: true, locked: false, expiresAt: 3000 });
    expect(isCrossDeviceLeaseActive()).toBe(true);

    const ensure = ensureActiveCrossDeviceLease();
    const check = JSON.parse(ws.sent.at(-1) ?? '{}') as { action?: string; requestId?: string };
    expect(check.action).toBe('acquire');
    expect(check.requestId).toBeTruthy();
    ws.receive({
      type: 'lease',
      active: true,
      locked: false,
      expiresAt: 4000,
      requestId: check.requestId,
    });
    await expect(ensure).resolves.toBe(true);
  });

  it('falls back to HTTP checking when a socket stops responding', async () => {
    vi.stubGlobal('WebSocket', FakeLeaseSocket);
    mocks.updateDriveLease.mockResolvedValue({
      supported: true,
      active: true,
      locked: false,
      expiresAt: 1000,
    });

    let ready = false;
    const access = acquireCrossDeviceAccess().then(() => {
      ready = true;
    });
    const ws = FakeLeaseSocket.instances[0];
    ws.open();
    expect(ready).toBe(false);
    await vi.advanceTimersByTimeAsync(CROSS_DEVICE_SOCKET_TIMEOUT_MS);
    await access;
    expect(ready).toBe(true);
    expect(isCrossDeviceLeaseActive()).toBe(true);
    expect(mocks.updateDriveLease).toHaveBeenCalledWith('acquire');
  });

  it('checks the lease immediately when the window regains focus', async () => {
    const listeners = new Map<string, () => void>();
    vi.stubGlobal('window', {
      addEventListener: (type: string, listener: () => void) => {
        listeners.set(type, listener);
      },
      dispatchEvent: vi.fn(),
    });
    mocks.updateDriveLease.mockResolvedValue({
      supported: true,
      active: true,
      locked: false,
      expiresAt: 1000,
    });

    await acquireCrossDeviceAccess();
    expect(mocks.updateDriveLease).toHaveBeenCalledTimes(1);
    listeners.get('focus')?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.updateDriveLease).toHaveBeenCalledTimes(2);
    expect(mocks.updateDriveLease).toHaveBeenLastCalledWith('acquire');
  });
});
