import { buildBackupArchive } from './backup';
import {
  ensureActiveCrossDeviceLease,
  isCrossDeviceLocked,
  releaseCrossDeviceLease,
} from './cross-device-lock';
import { readDatabaseSnapshot } from './database';
import {
  checkDriveConnection,
  connectGoogleDrive,
  disconnectGoogleDrive,
  DriveAuthError,
  getCachedDrivePresence,
  getDriveBackupInfo,
  getRemoteBackupRevision,
  hasKnownDriveConnection,
  restoreDriveBackup,
  uploadAutomaticBackup,
  type DriveBackupFile,
  type DriveBackupInfo,
  type DrivePresence,
  type RemoteBackupRevision,
} from './google-drive';
import { isOfflineMode } from './offline-mode';
import { normalizeData } from './store';
import { isTutorialMode } from './tutorial-mode';

export const AUTO_BACKUP_DELAY_MS = 60_000;
const LAST_BACKUP_KEY = 'vsr:drive:last-backup';
const PENDING_KEY = 'vsr:drive:pending';
const REMOTE_BASELINE_KEY = 'vsr:drive:remote-baseline';

export interface DriveConflictInfo {
  hasRemoteBackup: boolean;
  remoteModified?: string;
  baselineModified?: string;
}

export type DriveConflictChoice = 'local' | 'remote' | 'cancel';
export type DriveBackupResult = 'uploaded' | 'restored' | 'paused';
export type DriveConflictHandler = (conflict: DriveConflictInfo) => Promise<DriveConflictChoice>;
export type DriveAutoRestoreHandler = (file: DriveBackupFile) => Promise<boolean>;

export interface DriveState {
  connected: boolean | null;
  lastBackupAt: string | null;
  pending: boolean;
  backingUp: boolean;
  automaticModified?: string;
  conflict: DriveConflictInfo | null;
  presence: DrivePresence | null;
}

let connected: boolean | null = null;
let lastBackupAt: string | null = null;
let automaticModified: string | undefined;
let pending = false;
let backingUp = false;
let conflict: DriveConflictInfo | null = null;
let presence: DrivePresence | null = null;
let conflictHandler: DriveConflictHandler | null = null;
let autoRestoreHandler: DriveAutoRestoreHandler | null = null;
let autoRestoring = false;
let timer: number | undefined;
let running = false;
let listenersAttached = false;

function storageGet(key: string): string | null {
  try {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string | null): void {
  try {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore blocked storage */
  }
}

function emitState(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('vsr-drive-state', { detail: getDriveState() }));
}

function emitError(message: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('vsr-drive-error', { detail: { message } }));
}

function emitBackupCompleted(allowUpdate = true): void {
  if (!allowUpdate || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('vsr-drive-backup-completed'));
}

function readRemoteBaseline(): RemoteBackupRevision | null {
  const raw = storageGet(REMOTE_BASELINE_KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<RemoteBackupRevision> | null;
    if (!value || typeof value !== 'object') return null;
    if (value.fileId !== null && typeof value.fileId !== 'string') return null;
    if (value.modifiedTime !== null && typeof value.modifiedTime !== 'string') return null;
    return {
      fileId: value.fileId ?? null,
      modifiedTime: value.modifiedTime ?? null,
    };
  } catch {
    return null;
  }
}

function writeRemoteBaseline(revision: RemoteBackupRevision): void {
  storageSet(REMOTE_BASELINE_KEY, JSON.stringify(revision));
}

function clearRemoteBaseline(): void {
  storageSet(REMOTE_BASELINE_KEY, null);
}

function sameRevision(a: RemoteBackupRevision, b: RemoteBackupRevision): boolean {
  return a.fileId === b.fileId && a.modifiedTime === b.modifiedTime;
}

function baselineFromInfo(info: DriveBackupInfo): RemoteBackupRevision {
  return {
    fileId: info.automaticFileId ?? null,
    modifiedTime: info.automaticModified ?? null,
  };
}

export function setDriveConflictHandler(handler: DriveConflictHandler | null): void {
  conflictHandler = handler;
}

export function setDriveAutoRestoreHandler(handler: DriveAutoRestoreHandler | null): void {
  autoRestoreHandler = handler;
}

function recordRestoredBackup(modifiedTime?: string | null): void {
  if (modifiedTime) {
    automaticModified = modifiedTime;
    lastBackupAt = modifiedTime;
  } else {
    lastBackupAt = new Date().toISOString();
  }
  if (lastBackupAt) storageSet(LAST_BACKUP_KEY, lastBackupAt);
}

/** Record the remote backup version that this device is now in sync with. */
export function adoptRemoteBackupBaseline(file: {
  fileId?: string | null;
  modifiedTime?: string | null;
}): void {
  writeRemoteBaseline({
    fileId: file.fileId ?? null,
    modifiedTime: file.modifiedTime ?? null,
  });
  recordRestoredBackup(file.modifiedTime);
  conflict = null;
  emitState();
}

export function getDriveState(): DriveState {
  return {
    connected,
    lastBackupAt,
    pending,
    backingUp,
    automaticModified,
    conflict,
    presence,
  };
}

function syncStorage(): void {
  if (typeof window === 'undefined') return;
  const storedLast = storageGet(LAST_BACKUP_KEY);
  const storedPending = storageGet(PENDING_KEY);
  if (lastBackupAt === null && storedLast) lastBackupAt = storedLast;
  if (storedPending === '1') pending = true;
}

syncStorage();

function markPending(value: boolean): void {
  pending = value;
  storageSet(PENDING_KEY, value ? '1' : null);
  emitState();
}

function recordBackupSuccess(): void {
  lastBackupAt = new Date().toISOString();
  storageSet(LAST_BACKUP_KEY, lastBackupAt);
}

function clearBackupTimer(): void {
  if (timer !== undefined && typeof window !== 'undefined') window.clearTimeout(timer);
  timer = undefined;
}

async function createBackupBytes(): Promise<Uint8Array | null> {
  const snapshot = await readDatabaseSnapshot();
  if (snapshot.data === undefined) return null;
  const data = normalizeData(snapshot.data);
  const password = data.settings.pdfPassword.trim();
  if (!password) return null;
  return buildBackupArchive(data, snapshot.receipts, new Date(), password);
}

async function checkConnected(force = false): Promise<boolean> {
  if (!force && connected !== null) return connected;
  const status = await checkDriveConnection();
  if (status === 'unavailable') {
    if (connected === null && hasKnownDriveConnection()) connected = true;
    return connected === true;
  }
  connected = status === 'connected';
  const nextPresence = getCachedDrivePresence();
  if (connected && nextPresence) presence = nextPresence;
  else if (!connected) presence = null;
  emitState();
  return connected;
}

async function detectRemoteConflict(): Promise<DriveConflictInfo | null> {
  const remote = await getRemoteBackupRevision();
  const baseline = readRemoteBaseline();
  if (baseline === null) {
    writeRemoteBaseline(remote);
    return null;
  }
  if (sameRevision(remote, baseline)) return null;
  return {
    hasRemoteBackup: remote.fileId !== null,
    remoteModified: remote.modifiedTime ?? undefined,
    baselineModified: baseline.modifiedTime ?? undefined,
  };
}

async function prepareConflict(): Promise<'proceed' | 'restored' | 'paused'> {
  const detected = conflict ?? (await detectRemoteConflict());
  if (!detected) return 'proceed';
  let choice: DriveConflictChoice = 'cancel';
  if (conflictHandler) {
    try {
      choice = await conflictHandler(detected);
    } catch {
      choice = 'cancel';
    }
  }
  if (choice === 'local') {
    conflict = null;
    emitState();
    return 'proceed';
  }
  if (choice === 'remote') {
    conflict = null;
    if (pending) markPending(false);
    else emitState();
    return 'restored';
  }
  conflict = detected;
  clearBackupTimer();
  emitState();
  return 'paused';
}

async function uploadPreparedBackup(
  bytes: Uint8Array,
  allowUpdate: boolean,
): Promise<DriveBackupResult> {
  const decision = await prepareConflict();
  if (decision === 'restored') return 'restored';
  if (decision === 'paused') return 'paused';
  if (!(await ensureActiveCrossDeviceLease())) return 'paused';
  let uploaded = false;
  backingUp = true;
  emitState();
  try {
    const file = await uploadAutomaticBackup(bytes);
    writeRemoteBaseline({
      fileId: file.id,
      modifiedTime: file.modifiedTime ?? null,
    });
    conflict = null;
    recordBackupSuccess();
    automaticModified = file.modifiedTime;
    markPending(false);
    clearBackupTimer();
    uploaded = true;
    return 'uploaded';
  } catch (error) {
    if (error instanceof DriveAuthError) connected = false;
    throw error;
  } finally {
    backingUp = false;
    emitState();
    if (uploaded) emitBackupCompleted(allowUpdate);
  }
}

type AutoRestoreAttempt = 'restored' | 'busy' | 'failed';

async function restoreRemoteBackupAutomatically(
  remote: RemoteBackupRevision,
  detected: DriveConflictInfo,
): Promise<AutoRestoreAttempt> {
  if (autoRestoring) return 'busy';
  if (
    pending ||
    !autoRestoreHandler ||
    !detected.hasRemoteBackup ||
    remote.fileId === null ||
    isOfflineMode() ||
    isTutorialMode() ||
    backingUp ||
    isCrossDeviceLocked()
  ) {
    return 'failed';
  }
  autoRestoring = true;
  try {
    const leased = await ensureActiveCrossDeviceLease();
    if (!leased || isCrossDeviceLocked() || pending) return 'failed';
    const currentBaseline = readRemoteBaseline();
    if (currentBaseline && sameRevision(currentBaseline, remote)) return 'busy';
    const file = await restoreDriveBackup();
    if (pending || isCrossDeviceLocked()) return 'failed';
    const restored = await autoRestoreHandler(file);
    if (!restored) return 'failed';
    const adopted: RemoteBackupRevision = {
      fileId: file.fileId ?? remote.fileId,
      modifiedTime: file.modifiedTime ?? remote.modifiedTime,
    };
    writeRemoteBaseline(adopted);
    recordRestoredBackup(adopted.modifiedTime);
    conflict = null;
    clearBackupTimer();
    return 'restored';
  } catch (error) {
    if (error instanceof DriveAuthError) connected = false;
    return 'failed';
  } finally {
    autoRestoring = false;
  }
}

export async function refreshDriveBackupInfo(): Promise<DriveBackupInfo> {
  const info = await getDriveBackupInfo();
  connected = info.connected;
  if (info.presence) presence = info.presence;
  else if (!info.connected) presence = null;
  if (!info.connected) {
    automaticModified = undefined;
  } else if (info.automaticFilePresent !== undefined) {
    const baseline = readRemoteBaseline();
    const remote = baselineFromInfo(info);
    if (baseline === null) {
      writeRemoteBaseline(remote);
      automaticModified = info.automaticModified;
      conflict = null;
    } else if (sameRevision(remote, baseline)) {
      automaticModified = info.automaticModified ?? baseline.modifiedTime ?? undefined;
      conflict = null;
    } else {
      const detected: DriveConflictInfo = {
        hasRemoteBackup: remote.fileId !== null,
        remoteModified: remote.modifiedTime ?? undefined,
        baselineModified: baseline.modifiedTime ?? undefined,
      };
      const attempt = await restoreRemoteBackupAutomatically(remote, detected);
      if (attempt === 'failed') {
        conflict = detected;
        automaticModified = baseline.modifiedTime ?? undefined;
        clearBackupTimer();
      }
    }
  }
  emitState();
  return info;
}

export async function connectDriveBackup(): Promise<DriveBackupInfo | null> {
  await connectGoogleDrive();
  connected = true;
  conflict = null;
  presence = null;
  emitState();
  let info: DriveBackupInfo | null = null;
  try {
    info = await refreshDriveBackupInfo();
  } catch {
    /* keep the connected state even if metadata listing fails */
  }
  if (pending && !conflict) scheduleAutoBackup();
  return info;
}

export async function disconnectDriveBackup(): Promise<void> {
  await releaseCrossDeviceLease();
  await disconnectGoogleDrive();
  connected = false;
  automaticModified = undefined;
  conflict = null;
  presence = null;
  clearRemoteBaseline();
  clearBackupTimer();
  emitState();
}

export async function backupToDriveNow(
  options: { allowUpdate?: boolean } = {},
): Promise<DriveBackupResult> {
  if (isOfflineMode()) {
    throw new Error('Google Drive backups are off in local-only mode.');
  }
  if (isTutorialMode()) {
    throw new Error('Google Drive backups are off in trial mode.');
  }
  if (!(await checkConnected(true))) {
    throw new Error('Connect Google Drive before backing up.');
  }
  if (!(await ensureActiveCrossDeviceLease())) return 'paused';
  const bytes = await createBackupBytes();
  if (!bytes) {
    throw new Error('Set an encryption password before backing up to Google Drive.');
  }
  return uploadPreparedBackup(bytes, options.allowUpdate !== false);
}

export function clearDriveBackupStateAfterDelete(): void {
  clearBackupTimer();
  pending = false;
  backingUp = false;
  lastBackupAt = null;
  automaticModified = undefined;
  conflict = null;
  presence = null;
  clearRemoteBaseline();
  storageSet(PENDING_KEY, null);
  storageSet(LAST_BACKUP_KEY, null);
  emitState();
}

/** A backup was restored from Drive, so any queued local upload is no longer needed. */
export function clearPendingAutoBackup(): void {
  clearBackupTimer();
  const hadConflict = conflict !== null;
  conflict = null;
  if (pending) markPending(false);
  else if (hadConflict) emitState();
}

export async function restoreDriveBackupBytes(
  options: { adoptBaseline?: boolean } = {},
): Promise<DriveBackupFile> {
  try {
    const file = await restoreDriveBackup();
    if (options.adoptBaseline !== false) {
      automaticModified = file.modifiedTime;
      writeRemoteBaseline({
        fileId: file.fileId ?? null,
        modifiedTime: file.modifiedTime ?? null,
      });
      recordRestoredBackup(file.modifiedTime);
      conflict = null;
    }
    emitState();
    return file;
  } catch (error) {
    if (error instanceof DriveAuthError) {
      connected = false;
      emitState();
    }
    throw error;
  }
}

async function runScheduledAutoBackup(): Promise<void> {
  if (running) return;
  running = true;
  try {
    if (isCrossDeviceLocked()) return;
    const isConnected = await checkConnected();
    if (!isConnected) return;
    if (conflict) return;
    if (!(await ensureActiveCrossDeviceLease())) return;
    const bytes = await createBackupBytes();
    if (!bytes) return;
    const result = await uploadPreparedBackup(bytes, true);
    if (result === 'paused') {
      emitError(
        'Google Drive backup changed on another device. Backup paused until you choose which copy to keep.',
      );
    }
  } catch (error) {
    if (error instanceof DriveAuthError) {
      connected = false;
      emitState();
      emitError('Google Drive connection expired. Reconnect Google Drive from the backup menu.');
    } else if (error instanceof Error) {
      emitError(error.message);
    } else {
      emitError('Could not back up to Google Drive. Try again shortly.');
    }
  } finally {
    running = false;
  }
}

function attachListeners(): void {
  if (listenersAttached || typeof window === 'undefined') return;
  listenersAttached = true;
  window.addEventListener('online', () => {
    connected = null;
    if (pending && !conflict) scheduleAutoBackup();
    else void checkConnected();
  });
  window.addEventListener('vsr-device-locked', () => {
    clearBackupTimer();
  });
  window.addEventListener('vsr-device-unlocked', () => {
    if (pending && connected && !conflict) scheduleAutoBackup();
  });
}

export async function initDriveBackup(): Promise<void> {
  if (isOfflineMode() || isTutorialMode()) return;
  attachListeners();
  await checkConnected();
  if (connected) {
    try {
      await refreshDriveBackupInfo();
    } catch (error) {
      if (error instanceof DriveAuthError) {
        connected = false;
        emitState();
      }
    }
  }
  if (pending && connected && !conflict) scheduleAutoBackup();
}

export function scheduleAutoBackup(): void {
  if (typeof window === 'undefined' || isOfflineMode() || isTutorialMode()) return;
  markPending(true);
  if (connected === false || conflict || isCrossDeviceLocked()) return;
  if (timer !== undefined) window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    timer = undefined;
    void runScheduledAutoBackup();
  }, AUTO_BACKUP_DELAY_MS);
}

/** Used only by tests to reset module state. */
export function resetDriveBackupStateForTests(): void {
  connected = null;
  lastBackupAt = null;
  automaticModified = undefined;
  pending = false;
  backingUp = false;
  conflict = null;
  presence = null;
  conflictHandler = null;
  autoRestoreHandler = null;
  autoRestoring = false;
  running = false;
  clearBackupTimer();
}
