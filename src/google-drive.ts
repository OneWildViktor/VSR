import {
  DRIVE_AUTH_API_BASE,
  DRIVE_AUTH_BASE,
  DRIVE_AUTO_BACKUP_FILENAME,
  DRIVE_BACKUP_FOLDER,
  DRIVE_SAVED_REPORTS_FOLDER,
} from './drive-config';
import { getDeviceId } from './device-id';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const ZIP_MIME = 'application/zip';
const PDF_MIME = 'application/pdf';
const LOCAL_SESSION_KEY = 'vsr:drive:local-session';
const KNOWN_CONNECTION_KEY = 'vsr:drive:known-connected';
const LEGACY_REPORT_SNAPSHOT_FOLDER = 'report-snapshots';
const LEGACY_BACKUP_FOLDER = 'Vik’s Store Report Backups';

export type DriveConnectionStatus = 'connected' | 'disconnected' | 'unavailable';

export interface DriveBackupFile {
  bytes: Uint8Array;
  filename: string;
  modifiedTime?: string;
  fileId?: string;
}

export interface DrivePresence {
  /** Opaque hash of the connected Google account, when known by the Worker. */
  accountId: string | null;
  otherDevices: number;
  otherActiveDevices: number;
}

export type DriveLeaseAction = 'acquire' | 'takeover' | 'release';

export interface DriveLeaseResult {
  supported: boolean;
  active: boolean;
  locked: boolean;
  expiresAt?: number;
  released?: boolean;
}

export interface DriveBackupInfo {
  connected: boolean;
  automaticModified?: string;
  automaticFileId?: string;
  /** Undefined when Drive could not be listed (e.g. offline). */
  automaticFilePresent?: boolean;
  presence?: DrivePresence;
}

export interface RemoteBackupRevision {
  fileId: string | null;
  modifiedTime: string | null;
}

export class DriveAuthError extends Error {
  constructor(message = 'Google Drive connection expired. Reconnect Google Drive from the backup menu.') {
    super(message);
    this.name = 'DriveAuthError';
  }
}

function notifyDriveAuthRequired(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('vsr-drive-auth-required'));
  }
}

interface DriveFile {
  id: string;
  name: string;
  modifiedTime?: string;
  mimeType?: string;
}

let cachedToken: { token: string; expiresAt: number } | null = null;
let cachedPresence: DrivePresence | null = null;
let memorySession = '';

function isLocalDevClient(): boolean {
  return typeof window !== 'undefined' && window.location?.protocol === 'http:';
}

// Session tokens are no longer kept in browser storage on production origins;
// remove any legacy value left behind by older builds.
if (typeof window !== 'undefined' && !isLocalDevClient()) {
  try {
    localStorage.removeItem(LOCAL_SESSION_KEY);
  } catch {
    /* ignore blocked storage */
  }
  try {
    sessionStorage.removeItem(LOCAL_SESSION_KEY);
  } catch {
    /* ignore blocked storage */
  }
}

function driveErrorMessage(status: number): string {
  if (status === 401) {
    return 'Google Drive connection expired. Reconnect Google Drive from the backup menu.';
  }
  if (status === 403) return 'Google Drive refused the request. Check that Drive access is still allowed.';
  if (status === 404) return 'That Google Drive backup could not be found.';
  if (status === 429) return 'Google Drive is busy right now. Try again shortly.';
  return 'Google Drive could not complete the request. Try again shortly.';
}

export function clearDriveTokenCache(): void {
  cachedToken = null;
  cachedPresence = null;
}

export function getCachedDrivePresence(): DrivePresence | null {
  return cachedPresence;
}

function getLocalSession(): string {
  if (!isLocalDevClient()) return '';
  if (memorySession) return memorySession;
  try {
    const value = localStorage.getItem(LOCAL_SESSION_KEY);
    if (value) return value;
  } catch {
    /* ignore blocked storage */
  }
  try {
    return sessionStorage.getItem(LOCAL_SESSION_KEY) ?? '';
  } catch {
    return '';
  }
}

export function getDriveLocalSession(): string {
  return getLocalSession();
}

export function setLocalDriveSession(session: string): void {
  if (!session || !isLocalDevClient()) return;
  memorySession = session;
  try {
    localStorage.setItem(LOCAL_SESSION_KEY, session);
    return;
  } catch {
    /* ignore blocked storage */
  }
  try {
    sessionStorage.setItem(LOCAL_SESSION_KEY, session);
  } catch {
    /* ignore blocked storage */
  }
}

function setKnownDriveConnection(value: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (value) localStorage.setItem(KNOWN_CONNECTION_KEY, '1');
    else localStorage.removeItem(KNOWN_CONNECTION_KEY);
  } catch {
    /* ignore blocked storage */
  }
}

export function markDriveConnected(): void {
  setKnownDriveConnection(true);
}

export function hasKnownDriveConnection(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(KNOWN_CONNECTION_KEY) === '1';
  } catch {
    return false;
  }
}

function clearLocalDriveSession(): void {
  memorySession = '';
  try {
    localStorage.removeItem(LOCAL_SESSION_KEY);
  } catch {
    /* ignore blocked storage */
  }
  try {
    sessionStorage.removeItem(LOCAL_SESSION_KEY);
  } catch {
    /* ignore blocked storage */
  }
}

async function workerRequest(path: string, init: RequestInit = {}): Promise<Response> {
  try {
    const headers = new Headers(init.headers);
    const localSession = getLocalSession();
    if (localSession) headers.set('X-VSR-Session', localSession);
    headers.set('X-VSR-Device', getDeviceId());
    return await fetch(`${DRIVE_AUTH_API_BASE}${path}`, {
      ...init,
      headers,
      credentials: 'include',
      cache: 'no-store',
    });
  } catch {
    throw new Error('Could not reach Google Drive sign-in. Check your connection and try again.');
  }
}

export async function updateDriveLease(
  action: DriveLeaseAction,
): Promise<DriveLeaseResult | null> {
  try {
    const response = await workerRequest('/lease', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      supported?: unknown;
      active?: unknown;
      locked?: unknown;
      expiresAt?: unknown;
      released?: unknown;
    };
    return {
      supported: data.supported === true,
      active: data.active === true,
      locked: data.locked === true,
      ...(typeof data.expiresAt === 'number' && Number.isFinite(data.expiresAt)
        ? { expiresAt: data.expiresAt }
        : {}),
      ...(typeof data.released === 'boolean' ? { released: data.released } : {}),
    };
  } catch {
    return null;
  }
}

export function releaseDriveLeaseKeepalive(): void {
  try {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const localSession = getLocalSession();
    if (localSession) headers.set('X-VSR-Session', localSession);
    headers.set('X-VSR-Device', getDeviceId());
    void fetch(`${DRIVE_AUTH_API_BASE}/lease`, {
      method: 'POST',
      headers,
      credentials: 'include',
      cache: 'no-store',
      keepalive: true,
      body: JSON.stringify({ action: 'release' }),
    }).catch(() => undefined);
  } catch {
    /* ignore unload failures */
  }
}

interface DriveStatusPayload {
  connected?: unknown;
  accountId?: unknown;
  otherDevices?: unknown;
  otherActiveDevices?: unknown;
  otherSessions?: unknown;
  otherActiveSessions?: unknown;
}

function parseDrivePresence(data: DriveStatusPayload): DrivePresence {
  const count = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  return {
    accountId: typeof data.accountId === 'string' && data.accountId ? data.accountId : null,
    otherDevices: count(data.otherDevices ?? data.otherSessions),
    otherActiveDevices: count(data.otherActiveDevices ?? data.otherActiveSessions),
  };
}

async function fetchDriveConnectionStatus(): Promise<{
  status: DriveConnectionStatus;
  presence: DrivePresence | null;
}> {
  try {
    const response = await workerRequest('/status');
    if (!response.ok) return { status: 'unavailable', presence: null };
    const data = (await response.json()) as DriveStatusPayload;
    if (data.connected !== true) {
      cachedPresence = null;
      return { status: 'disconnected', presence: null };
    }
    setKnownDriveConnection(true);
    cachedPresence = parseDrivePresence(data);
    return { status: 'connected', presence: cachedPresence };
  } catch {
    return { status: 'unavailable', presence: null };
  }
}

export async function checkDriveConnection(): Promise<DriveConnectionStatus> {
  return (await fetchDriveConnectionStatus()).status;
}

export async function getDriveAuthStatus(): Promise<boolean> {
  return (await checkDriveConnection()) === 'connected';
}

/**
 * Confirm that the stored Google grant can still produce an access token.
 * This also removes an invalid session on the Worker and clears local markers.
 */
async function verifyDriveAccessWithMigration(allowMigration: boolean): Promise<DriveConnectionStatus> {
  try {
    let response = await workerRequest('/token');
    if (response.status === 401 && allowMigration && (await migrateLegacyDriveSession())) {
      response = await workerRequest('/token');
    }
    if (response.status === 401) {
      cachedToken = null;
      cachedPresence = null;
      clearLocalDriveSession();
      setKnownDriveConnection(false);
      return 'disconnected';
    }
    if (!response.ok) return 'unavailable';
    const data = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof data.access_token !== 'string' || data.access_token === '') {
      return 'unavailable';
    }
    const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600;
    cachedToken = { token: data.access_token, expiresAt: Date.now() + expiresIn * 1000 };
    setKnownDriveConnection(true);
    return 'connected';
  } catch {
    return 'unavailable';
  }
}

export async function verifyDriveAccess(): Promise<DriveConnectionStatus> {
  return verifyDriveAccessWithMigration(true);
}

export function startGoogleDriveAuthRedirect(): void {
  if (typeof window === 'undefined') throw new Error('Google Drive is only available in the browser.');
  const params = new URLSearchParams({
    origin: window.location.origin,
    mode: 'redirect',
  });
  window.location.assign(`${DRIVE_AUTH_BASE}/auth/start?${params.toString()}`);
}

export async function exchangeDriveSessionCode(code: string): Promise<boolean> {
  if (!code) return false;
  try {
    const response = await fetch(`${DRIVE_AUTH_API_BASE}/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      cache: 'no-store',
      body: JSON.stringify({ code }),
    });
    if (!response.ok) return false;
    const data = (await response.json()) as { ok?: unknown; session?: unknown };
    if (isLocalDevClient()) {
      if (typeof data.session !== 'string' || !data.session) return false;
      setLocalDriveSession(data.session);
      return true;
    }
    return data.ok === true;
  } catch {
    return false;
  }
}

let legacyMigrationAttempted = false;

async function migrateLegacyDriveSession(): Promise<boolean> {
  if (legacyMigrationAttempted || isLocalDevClient()) return false;
  if (DRIVE_AUTH_API_BASE === DRIVE_AUTH_BASE) return false;
  legacyMigrationAttempted = true;
  try {
    const response = await fetch(`${DRIVE_AUTH_BASE}/session/handoff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      cache: 'no-store',
      body: '{}',
    });
    if (!response.ok) return false;
    const data = (await response.json()) as { code?: unknown };
    if (typeof data.code !== 'string' || !data.code) return false;
    return await exchangeDriveSessionCode(data.code);
  } catch {
    return false;
  }
}

export async function connectGoogleDrive(): Promise<void> {
  if (typeof window === 'undefined') throw new Error('Google Drive is only available in the browser.');
  const popup = window.open(
    `${DRIVE_AUTH_BASE}/auth/start?origin=${encodeURIComponent(window.location.origin)}`,
    'vsr-drive-auth',
    'width=520,height=680,menubar=no,toolbar=no,resizable=yes,scrollbars=yes',
  );
  if (!popup) {
    throw new Error('The Google sign-in popup was blocked. Allow popups for this site and try again.');
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let checkingStatus = false;
    let checkingClosed = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      window.clearInterval(closedPoll);
      window.clearInterval(statusPoll);
      window.clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };
    const onMessage = (event: MessageEvent): void => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; ok?: boolean; error?: string; code?: string } | null;
      if (!data || data.type !== 'vsr-drive-auth') return;
      if (data.ok) {
        if (typeof data.code === 'string' && data.code) {
          void exchangeDriveSessionCode(data.code).then((exchanged) => {
            finish(
              exchanged
                ? undefined
                : new Error('Could not finish Google Drive sign-in. Please try again.'),
            );
          });
          return;
        }
        finish();
      } else {
        const detail = data.error === 'access_denied' ? 'Google Drive access was cancelled.' : '';
        finish(new Error(detail || 'Could not connect Google Drive. Please try again.'));
      }
    };
    const closedPoll = window.setInterval(() => {
      if (!popup.closed || checkingClosed) return;
      checkingClosed = true;
      void getDriveAuthStatus()
        .then((connected) => {
          if (connected) finish();
          else finish(new Error('Google Drive sign-in was cancelled.'));
        })
        .catch(() => finish(new Error('Google Drive sign-in was cancelled.')));
    }, 500);
    const statusPoll = window.setInterval(() => {
      if (checkingStatus) return;
      checkingStatus = true;
      void getDriveAuthStatus()
        .then((connected) => {
          checkingStatus = false;
          if (connected) {
            try {
              popup.close();
            } catch {
              /* ignore */
            }
            finish();
          }
        })
        .catch(() => {
          checkingStatus = false;
        });
    }, 1000);
    const timeout = window.setTimeout(() => {
      try {
        popup.close();
      } catch {
        /* ignore */
      }
      finish(new Error('Google Drive sign-in timed out. Try again.'));
    }, 120_000);
    window.addEventListener('message', onMessage);
  });
  clearDriveTokenCache();
  setKnownDriveConnection(true);
}

export async function disconnectGoogleDrive(): Promise<void> {
  clearDriveTokenCache();
  const response = await workerRequest('/disconnect', { method: 'POST' });
  if (!response.ok) throw new Error('Could not disconnect Google Drive. Try again shortly.');
  clearLocalDriveSession();
  cachedPresence = null;
  setKnownDriveConnection(false);
}

async function getAccessToken(force = false): Promise<string> {
  if (!force && cachedToken && cachedToken.expiresAt > Date.now() + 30_000) {
    return cachedToken.token;
  }
  const response = await workerRequest('/token');
  if (response.status === 401) {
    cachedToken = null;
    cachedPresence = null;
    clearLocalDriveSession();
    setKnownDriveConnection(false);
    notifyDriveAuthRequired();
    throw new DriveAuthError();
  }
  if (!response.ok) {
    throw new Error('Could not refresh Google Drive access. Try again shortly.');
  }
  const data = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
  if (typeof data.access_token !== 'string' || data.access_token === '') {
    throw new Error('Google Drive did not return an access token.');
  }
  const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600;
  cachedToken = { token: data.access_token, expiresAt: Date.now() + expiresIn * 1000 };
  return data.access_token;
}

async function driveFetch(url: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const token = await getAccessToken(!retry);
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers });
  } catch {
    throw new Error('Could not reach Google Drive. Check your connection and try again.');
  }
  if (response.status === 401 && retry) {
    cachedToken = null;
    return driveFetch(url, init, false);
  }
  if (!response.ok) {
    if (response.status === 401) {
      cachedToken = null;
      cachedPresence = null;
      clearLocalDriveSession();
      setKnownDriveConnection(false);
      notifyDriveAuthRequired();
    }
    const error =
      response.status === 401
        ? new DriveAuthError()
        : new Error(driveErrorMessage(response.status));
    throw error;
  }
  return response;
}

function escapeQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function multipartBoundary(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `vsr_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

async function listFiles(query: string, fields = 'files(id,name,modifiedTime)'): Promise<DriveFile[]> {
  const url = new URL(`${DRIVE_API}/files`);
  url.searchParams.set('q', query);
  url.searchParams.set('spaces', 'drive');
  url.searchParams.set('fields', fields);
  url.searchParams.set('pageSize', '10');
  const response = await driveFetch(url.toString(), { method: 'GET' });
  const data = (await response.json()) as { files?: DriveFile[] };
  return Array.isArray(data.files) ? data.files : [];
}

async function findFolder(name: string, parentId?: string): Promise<string | null> {
  const query = [
    `name = '${escapeQuery(name)}'`,
    `mimeType = '${FOLDER_MIME}'`,
    'trashed = false',
    parentId ? `'${escapeQuery(parentId)}' in parents` : '',
  ]
    .filter(Boolean)
    .join(' and ');
  const files = await listFiles(query);
  return files[0]?.id ?? null;
}

async function findOrCreateFolder(name: string, parentId?: string): Promise<string> {
  const existing = await findFolder(name, parentId);
  if (existing) return existing;
  const response = await driveFetch(`${DRIVE_API}/files?fields=id,name,modifiedTime`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      mimeType: FOLDER_MIME,
      ...(parentId ? { parents: [parentId] } : {}),
    }),
  });
  const data = (await response.json()) as DriveFile;
  if (!data.id) throw new Error('Google Drive did not return the new backup folder.');
  return data.id;
}

async function findFile(name: string, parentId: string): Promise<DriveFile | null> {
  const query = [
    `name = '${escapeQuery(name)}'`,
    `'${escapeQuery(parentId)}' in parents`,
    'trashed = false',
  ].join(' and ');
  const files = await listFiles(query);
  return files[0] ?? null;
}

async function uploadContent(
  existingId: string | null,
  name: string,
  parentId: string,
  bytes: Uint8Array,
  mimeType: string,
): Promise<DriveFile> {
  if (existingId) {
    const response = await driveFetch(
      `${DRIVE_UPLOAD}/files/${encodeURIComponent(existingId)}?uploadType=media&fields=id,name,modifiedTime`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': mimeType },
        body: bytes as unknown as BodyInit,
      },
    );
    return (await response.json()) as DriveFile;
  }
  const boundary = multipartBoundary();
  const metadata = JSON.stringify({ name, parents: [parentId], mimeType });
  const body = new Blob(
    [
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
      bytes as unknown as BlobPart,
      `\r\n--${boundary}--`,
    ],
    { type: `multipart/related; boundary=${boundary}` },
  );
  const response = await driveFetch(
    `${DRIVE_UPLOAD}/files?uploadType=multipart&fields=id,name,modifiedTime`,
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    },
  );
  return (await response.json()) as DriveFile;
}

async function upsertFile(
  folderId: string,
  name: string,
  bytes: Uint8Array,
  mimeType: string,
): Promise<DriveFile> {
  const existing = await findFile(name, folderId);
  return uploadContent(existing?.id ?? null, name, folderId, bytes, mimeType);
}

async function downloadFile(fileId: string): Promise<Uint8Array> {
  const response = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`,
    { method: 'GET' },
  );
  return new Uint8Array(await response.arrayBuffer());
}

async function findBackupFolder(): Promise<string | null> {
  const current = await findFolder(DRIVE_BACKUP_FOLDER);
  if (current) return current;
  const legacy = await findFolder(LEGACY_BACKUP_FOLDER);
  if (!legacy) return null;
  try {
    await driveFetch(
      `${DRIVE_API}/files/${encodeURIComponent(legacy)}?fields=id,name,modifiedTime`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: DRIVE_BACKUP_FOLDER }),
      },
    );
  } catch (error) {
    if (error instanceof DriveAuthError) throw error;
  }
  return legacy;
}

async function backupFolder(): Promise<string> {
  const existing = await findBackupFolder();
  if (existing) return existing;
  return findOrCreateFolder(DRIVE_BACKUP_FOLDER);
}

async function deleteDriveFile(fileId: string): Promise<void> {
  try {
    await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
  } catch (error) {
    if (error instanceof Error && /could not be found/i.test(error.message)) return;
    throw error;
  }
}

async function deleteFolderContents(folderId: string): Promise<void> {
  const files = await listFiles(
    `'${escapeQuery(folderId)}' in parents and trashed = false`,
    'files(id,name,mimeType)',
  );
  for (const file of files) {
    if (file.mimeType === FOLDER_MIME) {
      await deleteFolderContents(file.id);
    }
    await deleteDriveFile(file.id);
  }
}

async function removeLegacyReportSnapshots(rootId: string): Promise<void> {
  try {
    const legacyFolder = await findFolder(LEGACY_REPORT_SNAPSHOT_FOLDER, rootId);
    if (!legacyFolder) return;
    await deleteFolderContents(legacyFolder);
    await deleteDriveFile(legacyFolder);
  } catch {
    /* Best-effort cleanup of the removed report snapshot folder. */
  }
}

export async function uploadAutomaticBackup(bytes: Uint8Array): Promise<DriveFile> {
  const root = await backupFolder();
  const file = await upsertFile(root, DRIVE_AUTO_BACKUP_FILENAME, bytes, ZIP_MIME);
  await removeLegacyReportSnapshots(root);
  return file;
}

/** Save or replace a weekly report PDF in “Saved reports” inside the VSR Backups folder. */
export async function uploadReportToDrive(
  filename: string,
  bytes: Uint8Array,
): Promise<DriveFile> {
  const root = await backupFolder();
  const folder = await findOrCreateFolder(DRIVE_SAVED_REPORTS_FOLDER, root);
  return upsertFile(folder, filename, bytes, PDF_MIME);
}

export async function restoreDriveBackup(): Promise<DriveBackupFile> {
  const root = await findBackupFolder();
  if (!root) throw new Error('No Google Drive backups were found for this account.');
  const file = await findFile(DRIVE_AUTO_BACKUP_FILENAME, root);
  if (!file) throw new Error('No automatic backup was found in Google Drive yet.');
  const bytes = await downloadFile(file.id);
  return {
    bytes,
    filename: DRIVE_AUTO_BACKUP_FILENAME,
    modifiedTime: file.modifiedTime,
    fileId: file.id,
  };
}

/** Read the current remote backup identity without downloading its contents. */
export async function getRemoteBackupRevision(): Promise<RemoteBackupRevision> {
  const root = await findBackupFolder();
  if (!root) return { fileId: null, modifiedTime: null };
  const file = await findFile(DRIVE_AUTO_BACKUP_FILENAME, root);
  return {
    fileId: file?.id ?? null,
    modifiedTime: file?.modifiedTime ?? null,
  };
}

/** Remove every app-created backup file and folder from Google Drive. */
export async function deleteGoogleDriveBackups(): Promise<void> {
  const root = await findBackupFolder();
  if (!root) return;
  await deleteFolderContents(root);
  await deleteDriveFile(root);
}

export async function getDriveBackupInfo(): Promise<DriveBackupInfo> {
  const status = await fetchDriveConnectionStatus();
  if (status.status === 'unavailable') {
    return { connected: hasKnownDriveConnection() };
  }
  if (status.status !== 'connected') return { connected: false };
  const presence = status.presence ?? undefined;
  try {
    const root = await findBackupFolder();
    if (!root) return { connected: true, automaticFilePresent: false, presence };
    const automatic = await findFile(DRIVE_AUTO_BACKUP_FILENAME, root);
    return {
      connected: true,
      automaticModified: automatic?.modifiedTime,
      automaticFileId: automatic?.id,
      automaticFilePresent: automatic !== null,
      presence,
    };
  } catch (error) {
    if (error instanceof DriveAuthError) return { connected: false };
    // The status endpoint says connected, but Drive could not be listed right now.
    return { connected: true, presence };
  }
}
