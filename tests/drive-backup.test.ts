import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readDatabaseSnapshot: vi.fn(),
  buildBackupArchive: vi.fn(),
  checkDriveConnection: vi.fn(),
  connectGoogleDrive: vi.fn(),
  disconnectGoogleDrive: vi.fn(),
  getCachedDrivePresence: vi.fn(),
  getDriveBackupInfo: vi.fn(),
  getRemoteBackupRevision: vi.fn(),
  hasKnownDriveConnection: vi.fn(),
  restoreDriveBackup: vi.fn(),
  uploadAutomaticBackup: vi.fn(),
  isCrossDeviceLocked: vi.fn(),
  ensureActiveCrossDeviceLease: vi.fn(),
  releaseCrossDeviceLease: vi.fn(),
}));

vi.mock('../src/cross-device-lock', () => ({
  isCrossDeviceLocked: mocks.isCrossDeviceLocked,
  ensureActiveCrossDeviceLease: mocks.ensureActiveCrossDeviceLease,
  releaseCrossDeviceLease: mocks.releaseCrossDeviceLease,
}));
vi.mock('../src/database', () => ({
  readDatabaseSnapshot: mocks.readDatabaseSnapshot,
}));
vi.mock('../src/backup', () => ({
  buildBackupArchive: mocks.buildBackupArchive,
}));
vi.mock('../src/google-drive', () => ({
  checkDriveConnection: mocks.checkDriveConnection,
  connectGoogleDrive: mocks.connectGoogleDrive,
  disconnectGoogleDrive: mocks.disconnectGoogleDrive,
  DriveAuthError: class DriveAuthError extends Error {},
  getCachedDrivePresence: mocks.getCachedDrivePresence,
  getDriveBackupInfo: mocks.getDriveBackupInfo,
  getRemoteBackupRevision: mocks.getRemoteBackupRevision,
  hasKnownDriveConnection: mocks.hasKnownDriveConnection,
  restoreDriveBackup: mocks.restoreDriveBackup,
  uploadAutomaticBackup: mocks.uploadAutomaticBackup,
}));

import * as driveBackup from '../src/drive-backup';
import { getBackupStatusDisplay } from '../src/backup-status';
import { enableOfflineMode } from '../src/offline-mode';

const sampleData = {
  version: 2,
  settings: {
    storeName: 'Test Store',
    managerName: 'Tester',
    currency: 'GBP',
    weekStartsOn: 1,
    theme: 'light',
    pdfPassword: '1234',
    postOfficeEnabled: true,
    g4sEnabled: false,
  },
  entries: {},
  weeklyReports: {},
};

function installBrowserStubs(store: Map<string, string>): void {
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
    dispatchEvent: vi.fn(),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: vi.fn(),
  });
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
}

let storage: Map<string, string>;

beforeEach(() => {
  vi.clearAllMocks();
  storage = new Map();
  installBrowserStubs(storage);
  driveBackup.resetDriveBackupStateForTests();
  mocks.readDatabaseSnapshot.mockResolvedValue({ data: sampleData, receipts: [] });
  mocks.buildBackupArchive.mockResolvedValue(new Uint8Array([1, 2, 3]));
  mocks.checkDriveConnection.mockResolvedValue('connected');
  mocks.getCachedDrivePresence.mockReturnValue(null);
  mocks.hasKnownDriveConnection.mockReturnValue(true);
  mocks.isCrossDeviceLocked.mockReturnValue(false);
  mocks.ensureActiveCrossDeviceLease.mockResolvedValue(true);
  mocks.releaseCrossDeviceLease.mockResolvedValue(undefined);
  mocks.getRemoteBackupRevision.mockResolvedValue({
    fileId: 'file-1',
    modifiedTime: '2026-12-30T10:00:00.000Z',
  });
  mocks.uploadAutomaticBackup.mockResolvedValue({
    id: 'file-1',
    name: 'automatic-backup.zip',
    modifiedTime: '2026-12-30T10:00:00.000Z',
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Google Drive backup conflicts', () => {
  it('pauses on remote change, then allows overwriting Drive with local data', async () => {
    expect(await driveBackup.backupToDriveNow()).toBe('uploaded');
    expect(mocks.uploadAutomaticBackup).toHaveBeenCalledTimes(1);
    expect(storage.get('vsr:drive:remote-baseline')).toBe(
      JSON.stringify({ fileId: 'file-1', modifiedTime: '2026-12-30T10:00:00.000Z' }),
    );

    mocks.getRemoteBackupRevision.mockResolvedValue({
      fileId: 'file-1',
      modifiedTime: '2026-12-30T11:00:00.000Z',
    });
    const cancel = vi.fn(async () => 'cancel' as const);
    driveBackup.setDriveConflictHandler(cancel);

    expect(await driveBackup.backupToDriveNow()).toBe('paused');
    expect(cancel).toHaveBeenCalledWith({
      hasRemoteBackup: true,
      remoteModified: '2026-12-30T11:00:00.000Z',
      baselineModified: '2026-12-30T10:00:00.000Z',
    });
    expect(driveBackup.getDriveState().conflict).toEqual({
      hasRemoteBackup: true,
      remoteModified: '2026-12-30T11:00:00.000Z',
      baselineModified: '2026-12-30T10:00:00.000Z',
    });
    expect(mocks.uploadAutomaticBackup).toHaveBeenCalledTimes(1);

    mocks.uploadAutomaticBackup.mockResolvedValue({
      id: 'file-1',
      name: 'automatic-backup.zip',
      modifiedTime: '2026-12-30T12:00:00.000Z',
    });
    driveBackup.setDriveConflictHandler(vi.fn(async () => 'local' as const));

    expect(await driveBackup.backupToDriveNow()).toBe('uploaded');
    expect(mocks.uploadAutomaticBackup).toHaveBeenCalledTimes(2);
    expect(driveBackup.getDriveState().conflict).toBeNull();
    expect(storage.get('vsr:drive:remote-baseline')).toBe(
      JSON.stringify({ fileId: 'file-1', modifiedTime: '2026-12-30T12:00:00.000Z' }),
    );
  });

  it('does not upload when the user chooses the Drive backup', async () => {
    await driveBackup.backupToDriveNow();
    mocks.getRemoteBackupRevision.mockResolvedValue({
      fileId: 'file-1',
      modifiedTime: '2026-12-30T11:00:00.000Z',
    });
    driveBackup.setDriveConflictHandler(vi.fn(async () => 'remote' as const));

    expect(await driveBackup.backupToDriveNow()).toBe('restored');
    expect(mocks.uploadAutomaticBackup).toHaveBeenCalledTimes(1);
    expect(driveBackup.getDriveState().conflict).toBeNull();
  });

  it('flags a conflict when another device removes the remote backup', async () => {
    await driveBackup.backupToDriveNow();
    mocks.getRemoteBackupRevision.mockResolvedValue({
      fileId: null,
      modifiedTime: null,
    });
    const handler = vi.fn(async () => 'cancel' as const);
    driveBackup.setDriveConflictHandler(handler);

    expect(await driveBackup.backupToDriveNow()).toBe('paused');
    expect(handler).toHaveBeenCalledWith({
      hasRemoteBackup: false,
      remoteModified: undefined,
      baselineModified: '2026-12-30T10:00:00.000Z',
    });
  });

  it('exposes Google account presence reported by the Worker', async () => {
    const presence = {
      accountId: 'account-hash-1',
      otherDevices: 2,
      otherActiveDevices: 1,
    };
    mocks.getDriveBackupInfo.mockResolvedValue({ connected: true, presence });

    await driveBackup.refreshDriveBackupInfo();

    expect(driveBackup.getDriveState().presence).toEqual(presence);
  });

  it('does not upload when another device holds the active lease', async () => {
    mocks.ensureActiveCrossDeviceLease.mockResolvedValue(false);

    expect(await driveBackup.backupToDriveNow()).toBe('paused');
    expect(mocks.uploadAutomaticBackup).not.toHaveBeenCalled();
  });

  it('exposes backup progress while an upload is running', async () => {
    let finishUpload: (file: { id: string; name: string; modifiedTime: string }) => void = () => undefined;
    mocks.uploadAutomaticBackup.mockReturnValueOnce(
      new Promise((resolve) => {
        finishUpload = resolve;
      }),
    );

    const backup = driveBackup.backupToDriveNow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(driveBackup.getDriveState().backingUp).toBe(true);

    finishUpload({
      id: 'file-1',
      name: 'automatic-backup.zip',
      modifiedTime: '2026-12-30T11:42:00.000Z',
    });
    await expect(backup).resolves.toBe('uploaded');
    expect(driveBackup.getDriveState().backingUp).toBe(false);
    expect(driveBackup.getDriveState().lastBackupAt).toBeTruthy();
  });

  it('marks a backup due after a change and signals done after upload finishes', async () => {
    driveBackup.scheduleAutoBackup();
    expect(driveBackup.getDriveState()).toMatchObject({ pending: true, backingUp: false });
    expect(storage.get('vsr:drive:pending')).toBe('1');
    expect(getBackupStatusDisplay(driveBackup.getDriveState())).toMatchObject({
      text: 'Backup due',
      tone: 'due',
    });

    await expect(driveBackup.backupToDriveNow()).resolves.toBe('uploaded');
    expect(driveBackup.getDriveState()).toMatchObject({ pending: false, backingUp: false });
    expect(storage.get('vsr:drive:pending')).toBeUndefined();
    expect(driveBackup.getDriveState().lastBackupAt).toBeTruthy();
    expect(getBackupStatusDisplay(driveBackup.getDriveState(), true)).toMatchObject({
      text: 'Backed up',
      tone: 'done',
    });
    expect(getBackupStatusDisplay(driveBackup.getDriveState())).toMatchObject({
      tone: 'idle',
    });
  });

  it('reports disconnected Drive and refuses backup when there is no connection', async () => {
    mocks.checkDriveConnection.mockResolvedValue('disconnected');

    await driveBackup.initDriveBackup();

    expect(driveBackup.getDriveState().connected).toBe(false);
    expect(getBackupStatusDisplay(driveBackup.getDriveState())).toMatchObject({
      text: 'Backup paused',
      tone: 'paused',
    });
    await expect(driveBackup.backupToDriveNow()).rejects.toThrow(
      'Connect Google Drive before backing up.',
    );
    expect(mocks.uploadAutomaticBackup).not.toHaveBeenCalled();
  });

  it('keeps working offline when the Drive connection is unavailable but previously known', async () => {
    mocks.checkDriveConnection.mockResolvedValue('unavailable');
    mocks.getDriveBackupInfo.mockResolvedValue({ connected: true });

    await driveBackup.initDriveBackup();

    expect(driveBackup.getDriveState().connected).toBe(true);
  });

  it('keeps Google Drive backups off in local-only mode', async () => {
    enableOfflineMode();
    driveBackup.scheduleAutoBackup();
    await driveBackup.initDriveBackup();

    expect(driveBackup.getDriveState()).toMatchObject({ pending: false, backingUp: false });
    expect(storage.get('vsr:drive:pending')).toBeUndefined();
    expect(mocks.checkDriveConnection).not.toHaveBeenCalled();
    await expect(driveBackup.backupToDriveNow()).rejects.toThrow('local-only mode');
    expect(mocks.uploadAutomaticBackup).not.toHaveBeenCalled();
  });

  it('keeps Google Drive backups off in trial mode', async () => {
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => (key === 'vsr:tutorial:active' ? '1' : null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });

    driveBackup.scheduleAutoBackup();
    await driveBackup.initDriveBackup();

    expect(driveBackup.getDriveState()).toMatchObject({ pending: false, backingUp: false });
    expect(storage.get('vsr:drive:pending')).toBeUndefined();
    expect(mocks.checkDriveConnection).not.toHaveBeenCalled();
    await expect(driveBackup.backupToDriveNow()).rejects.toThrow('trial mode');
    expect(mocks.uploadAutomaticBackup).not.toHaveBeenCalled();
  });
});

describe('Google Drive remote overwrite on another device', () => {
  const T1 = '2026-12-30T10:00:00.000Z';
  const T2 = '2026-12-30T11:00:00.000Z';

  async function seedDeviceAtBaselineT1(): Promise<void> {
    expect(await driveBackup.backupToDriveNow()).toBe('uploaded');
    expect(driveBackup.getDriveState().pending).toBe(false);
    expect(storage.get('vsr:drive:remote-baseline')).toBe(
      JSON.stringify({ fileId: 'file-1', modifiedTime: T1 }),
    );
  }

  function mockRemoteOverride(): void {
    mocks.getDriveBackupInfo.mockResolvedValue({
      connected: true,
      automaticFilePresent: true,
      automaticFileId: 'file-1',
      automaticModified: T2,
    });
    mocks.restoreDriveBackup.mockResolvedValue({
      bytes: new Uint8Array([9, 8, 7]),
      filename: 'automatic-backup.zip',
      modifiedTime: T2,
      fileId: 'file-1',
    });
  }

  it('auto-restores updated data and receipt callback with T2 baseline and timestamps when there are no pending edits', async () => {
    await seedDeviceAtBaselineT1();
    mockRemoteOverride();
    let localData = 'T1 data';
    const restoreHandler = vi.fn(
      async (file: { bytes: Uint8Array; filename: string; modifiedTime?: string }) => {
        expect(file.bytes).toEqual(new Uint8Array([9, 8, 7]));
        expect(file.filename).toBe('automatic-backup.zip');
        expect(file.modifiedTime).toBe(T2);
        localData = 'T2 data';
        return true;
      },
    );
    driveBackup.setDriveAutoRestoreHandler(restoreHandler);

    await driveBackup.refreshDriveBackupInfo();

    expect(restoreHandler).toHaveBeenCalledTimes(1);
    expect(localData).toBe('T2 data');
    expect(mocks.uploadAutomaticBackup).toHaveBeenCalledTimes(1);
    expect(storage.get('vsr:drive:remote-baseline')).toBe(
      JSON.stringify({ fileId: 'file-1', modifiedTime: T2 }),
    );
    const state = driveBackup.getDriveState();
    expect(state).toMatchObject({
      conflict: null,
      pending: false,
      automaticModified: T2,
      lastBackupAt: T2,
    });
    expect(storage.get('vsr:drive:last-backup')).toBe(T2);
    expect(getBackupStatusDisplay(state)).toMatchObject({
      tone: 'idle',
      text: /^Last backup /,
      title: /^Last backup: /,
    });
  });

  it('pauses without replacing pending local edits and keeps the baselined timestamp', async () => {
    await seedDeviceAtBaselineT1();
    const lastBackupBefore = driveBackup.getDriveState().lastBackupAt;
    driveBackup.scheduleAutoBackup();
    mockRemoteOverride();
    const localData = 'T1 data with unsynced edit';
    const restoreHandler = vi.fn(async () => true);
    driveBackup.setDriveAutoRestoreHandler(restoreHandler);

    await driveBackup.refreshDriveBackupInfo();

    expect(restoreHandler).not.toHaveBeenCalled();
    expect(mocks.restoreDriveBackup).not.toHaveBeenCalled();
    expect(localData).toBe('T1 data with unsynced edit');
    expect(storage.get('vsr:drive:remote-baseline')).toBe(
      JSON.stringify({ fileId: 'file-1', modifiedTime: T1 }),
    );
    const state = driveBackup.getDriveState();
    expect(state).toMatchObject({
      pending: true,
      automaticModified: T1,
      lastBackupAt: lastBackupBefore,
      conflict: {
        hasRemoteBackup: true,
        remoteModified: T2,
        baselineModified: T1,
      },
    });
    expect(getBackupStatusDisplay(state)).toMatchObject({
      tone: 'paused',
      text: 'Backup paused',
    });
  });

  it('pauses without claiming the remote timestamp when auto-restore cannot safely finish', async () => {
    await seedDeviceAtBaselineT1();
    const lastBackupBefore = driveBackup.getDriveState().lastBackupAt;
    mockRemoteOverride();
    driveBackup.setDriveAutoRestoreHandler(vi.fn(async () => false));

    await driveBackup.refreshDriveBackupInfo();

    expect(mocks.restoreDriveBackup).toHaveBeenCalledTimes(1);
    const state = driveBackup.getDriveState();
    expect(state).toMatchObject({
      conflict: {
        hasRemoteBackup: true,
        remoteModified: T2,
        baselineModified: T1,
      },
      automaticModified: T1,
      lastBackupAt: lastBackupBefore,
    });
    expect(storage.get('vsr:drive:remote-baseline')).toBe(
      JSON.stringify({ fileId: 'file-1', modifiedTime: T1 }),
    );
    expect(getBackupStatusDisplay(state)).toMatchObject({
      tone: 'paused',
      text: 'Backup paused',
    });
  });

  it('does not auto-restore while locked to another active device', async () => {
    await seedDeviceAtBaselineT1();
    mockRemoteOverride();
    mocks.isCrossDeviceLocked.mockReturnValue(true);
    const restoreHandler = vi.fn(async () => true);
    driveBackup.setDriveAutoRestoreHandler(restoreHandler);

    await driveBackup.refreshDriveBackupInfo();

    expect(restoreHandler).not.toHaveBeenCalled();
    expect(mocks.restoreDriveBackup).not.toHaveBeenCalled();
    expect(driveBackup.getDriveState()).toMatchObject({
      conflict: {
        hasRemoteBackup: true,
        remoteModified: T2,
        baselineModified: T1,
      },
      automaticModified: T1,
    });
  });

  it('keeps timestamps and status consistent after resolving with the Drive backup', async () => {
    await seedDeviceAtBaselineT1();
    driveBackup.scheduleAutoBackup();
    mockRemoteOverride();
    driveBackup.setDriveAutoRestoreHandler(vi.fn(async () => true));
    await driveBackup.refreshDriveBackupInfo();

    driveBackup.adoptRemoteBackupBaseline({ fileId: 'file-1', modifiedTime: T2 });
    driveBackup.clearPendingAutoBackup();

    const state = driveBackup.getDriveState();
    expect(state).toMatchObject({
      conflict: null,
      pending: false,
      automaticModified: T2,
      lastBackupAt: T2,
    });
    expect(storage.get('vsr:drive:remote-baseline')).toBe(
      JSON.stringify({ fileId: 'file-1', modifiedTime: T2 }),
    );
    expect(storage.get('vsr:drive:pending')).toBeUndefined();
    expect(getBackupStatusDisplay(state)).toMatchObject({
      tone: 'idle',
      text: /^Last backup /,
    });
  });
});
