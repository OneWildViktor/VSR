import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDeviceIdForTests } from '../src/device-id';
import {
  checkDriveConnection,
  clearDriveTokenCache,
  deleteGoogleDriveBackups,
  disconnectGoogleDrive,
  getCachedDrivePresence,
  getDriveBackupInfo,
  hasKnownDriveConnection,
  markDriveConnected,
  restoreDriveBackup,
  updateDriveLease,
  uploadAutomaticBackup,
  uploadReportToDrive,
  verifyDriveAccess,
} from '../src/google-drive';

interface RecordedCall {
  url: string;
  method: string;
  headers: Headers;
  body?: BodyInit | null;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fileQuery(url: URL): string {
  return url.searchParams.get('q') ?? '';
}

describe('Google Drive backup storage', () => {
  let calls: RecordedCall[];

  beforeEach(() => {
    clearDriveTokenCache();
    resetDeviceIdForTests();
    calls = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps the offline connection marker when Google Drive disconnect fails', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      clear: () => values.clear(),
      key: (index: number) => Array.from(values.keys())[index] ?? null,
      get length() {
        return values.size;
      },
    });

    markDriveConnected();
    expect(hasKnownDriveConnection()).toBe(true);

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockRejectedValueOnce(new Error('offline'));
    await expect(disconnectGoogleDrive()).rejects.toThrow(/check your connection/i);
    expect(hasKnownDriveConnection()).toBe(true);

    fetchSpy.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await disconnectGoogleDrive();
    expect(hasKnownDriveConnection()).toBe(false);
  });

  it('creates the backup folder and uploads the automatic backup as multipart data', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? new URL(input) : new URL(input instanceof Request ? input.url : String(input));
      const method = init.method ?? 'GET';
      const headers = new Headers(init.headers);
      calls.push({ url: url.toString(), method, headers, body: init.body });

      if (url.hostname === 'vsr-auth.example.com' && url.pathname === '/token') {
        return jsonResponse({ access_token: 'access-1', expires_in: 3600 });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files' && method === 'GET') {
        const q = fileQuery(url);
        if (q.includes("mimeType = 'application/vnd.google-apps.folder'")) return jsonResponse({ files: [] });
        return jsonResponse({ files: [] });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files' && method === 'POST') {
        expect(JSON.parse(String(init.body))).toMatchObject({
          name: 'VSR Backups',
          mimeType: 'application/vnd.google-apps.folder',
        });
        return jsonResponse({ id: 'folder-root', name: 'VSR Backups' });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/upload/drive/v3/files' && method === 'POST') {
        expect(url.searchParams.get('uploadType')).toBe('multipart');
        expect(headers.get('Content-Type')).toMatch(/^multipart\/related; boundary=vsr_/);
        return jsonResponse({ id: 'auto-file', name: 'automatic-backup.zip', modifiedTime: '2026-12-29T10:00:00.000Z' });
      }
      throw new Error(`Unexpected request: ${method} ${url.toString()}`);
    });

    const bytes = new TextEncoder().encode('encrypted-backup');
    const file = await uploadAutomaticBackup(bytes);
    expect(file).toEqual({
      id: 'auto-file',
      name: 'automatic-backup.zip',
      modifiedTime: '2026-12-29T10:00:00.000Z',
    });

    const multipart = calls.find((call) => call.url.includes('/upload/drive/v3/files'));
    expect(multipart).toBeTruthy();
    expect(multipart?.headers.get('Authorization')).toBe('Bearer access-1');
    const body = multipart?.body as Blob;
    const text = await body.text();
    expect(text).toContain('"name":"automatic-backup.zip"');
    expect(text).toContain('"parents":["folder-root"]');
    expect(text).toContain('encrypted-backup');
  });

  it('saves report PDFs in Saved reports inside VSR Backups', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? new URL(input) : new URL(input instanceof Request ? input.url : String(input));
      const method = init.method ?? 'GET';
      calls.push({ url: url.toString(), method, headers: new Headers(init.headers), body: init.body });

      if (url.hostname === 'vsr-auth.example.com' && url.pathname === '/token') {
        return jsonResponse({ access_token: 'access-report', expires_in: 3600 });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files' && method === 'GET') {
        const q = fileQuery(url);
        if (q.includes("mimeType = 'application/vnd.google-apps.folder'") && q.includes("name = 'VSR Backups'")) {
          return jsonResponse({ files: [{ id: 'backup-root', name: 'VSR Backups' }] });
        }
        if (q.includes("mimeType = 'application/vnd.google-apps.folder'") && q.includes("name = 'Saved reports'")) {
          expect(q).toContain("'backup-root' in parents");
          return jsonResponse({ files: [{ id: 'saved-reports-folder', name: 'Saved reports' }] });
        }
        return jsonResponse({ files: [] });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files' && method === 'POST') {
        throw new Error('The report folder should already exist inside VSR Backups');
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/upload/drive/v3/files' && method === 'POST') {
        expect(url.searchParams.get('uploadType')).toBe('multipart');
        return jsonResponse({
          id: 'report-file',
          name: '2026-12-21-weekly-report-riverside-books-coffee.pdf',
          modifiedTime: '2026-12-30T10:00:00.000Z',
        });
      }
      throw new Error(`Unexpected request: ${method} ${url.toString()}`);
    });

    const filename = '2026-12-21-weekly-report-riverside-books-coffee.pdf';
    const file = await uploadReportToDrive(filename, new TextEncoder().encode('%PDF-1.7 report'));
    expect(file.id).toBe('report-file');
    const upload = calls.find((call) => call.url.includes('/upload/drive/v3/files'));
    expect(upload?.headers.get('Content-Type')).toMatch(/^multipart\/related; boundary=vsr_/);
    const body = await (upload?.body as Blob).text();
    expect(body).toContain(`"name":"${filename}"`);
    expect(body).toContain('"parents":["saved-reports-folder"]');
    expect(body).toContain('"mimeType":"application/pdf"');
  });

  it('renames the legacy backup folder to VSR Backups', async () => {
    let renamedTo: unknown = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? new URL(input) : new URL(input instanceof Request ? input.url : String(input));
      const method = init.method ?? 'GET';
      if (url.hostname === 'vsr-auth.example.com' && url.pathname === '/status') {
        return jsonResponse({ connected: true, accountId: null, otherDevices: 0, otherActiveDevices: 0 });
      }
      if (url.hostname === 'vsr-auth.example.com' && url.pathname === '/token') {
        return jsonResponse({ access_token: 'access-migrate', expires_in: 3600 });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files' && method === 'GET') {
        const q = fileQuery(url);
        if (q.includes("mimeType = 'application/vnd.google-apps.folder'") && q.includes("name = 'VSR Backups'")) {
          return jsonResponse({ files: [] });
        }
        if (q.includes("mimeType = 'application/vnd.google-apps.folder'") && q.includes('Vik’s Store Report Backups')) {
          return jsonResponse({ files: [{ id: 'legacy-root', name: 'Vik’s Store Report Backups' }] });
        }
        return jsonResponse({ files: [] });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files/legacy-root' && method === 'PATCH') {
        renamedTo = (JSON.parse(String(init.body)) as { name?: unknown }).name;
        return jsonResponse({ id: 'legacy-root', name: 'VSR Backups' });
      }
      throw new Error(`Unexpected request: ${method} ${url.toString()}`);
    });

    const info = await getDriveBackupInfo();
    expect(renamedTo).toBe('VSR Backups');
    expect(info.connected).toBe(true);
    expect(info.automaticFilePresent).toBe(false);
  });

  it('overwrites the automatic backup and removes the legacy report-snapshots folder', async () => {
    const deleted: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? new URL(input) : new URL(input instanceof Request ? input.url : String(input));
      const method = init.method ?? 'GET';
      calls.push({ url: url.toString(), method, headers: new Headers(init.headers), body: init.body });

      if (url.hostname === 'vsr-auth.example.com' && url.pathname === '/token') {
        return jsonResponse({ access_token: 'access-2', expires_in: 3600 });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files' && method === 'GET') {
        const q = fileQuery(url);
        if (q.includes("mimeType = 'application/vnd.google-apps.folder'") && q.includes('VSR Backups')) {
          return jsonResponse({ files: [{ id: 'root', name: 'VSR Backups' }] });
        }
        if (q.includes("mimeType = 'application/vnd.google-apps.folder'") && q.includes('report-snapshots')) {
          return jsonResponse({ files: [{ id: 'legacy', name: 'report-snapshots' }] });
        }
        if (q.includes("name = 'automatic-backup.zip'")) {
          return jsonResponse({ files: [{ id: 'old-auto', name: 'automatic-backup.zip' }] });
        }
        if (q.includes("'legacy' in parents")) {
          return jsonResponse({
            files: [
              { id: 'legacy-backup', name: 'backup.zip', mimeType: 'application/zip' },
              { id: 'legacy-report', name: 'weekly-report.pdf', mimeType: 'application/pdf' },
            ],
          });
        }
        return jsonResponse({ files: [] });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname.startsWith('/upload/drive/v3/files/') && method === 'PATCH') {
        return jsonResponse({
          id: 'old-auto',
          name: 'automatic-backup.zip',
          modifiedTime: '2026-12-29T11:00:00.000Z',
        });
      }
      if (url.hostname === 'www.googleapis.com' && method === 'DELETE') {
        deleted.push(url.pathname.split('/').pop() ?? '');
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected request: ${method} ${url.toString()}`);
    });

    const uploaded = await uploadAutomaticBackup(new TextEncoder().encode('automatic-backup'));
    expect(uploaded.id).toBe('old-auto');

    const patches = calls.filter((call) => call.method === 'PATCH');
    expect(patches).toHaveLength(1);
    expect(patches[0].url).toContain('/upload/drive/v3/files/old-auto?uploadType=media');
    expect(patches[0].headers.get('Content-Type')).toBe('application/zip');
    expect(deleted).toEqual(['legacy-backup', 'legacy-report', 'legacy']);
  });

  it('downloads the automatic backup for restore', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? new URL(input) : new URL(input instanceof Request ? input.url : String(input));
      const method = init.method ?? 'GET';
      if (url.hostname === 'vsr-auth.example.com' && url.pathname === '/token') {
        return jsonResponse({ access_token: 'access-3', expires_in: 3600 });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files' && method === 'GET') {
        const q = fileQuery(url);
        if (q.includes("mimeType = 'application/vnd.google-apps.folder'")) {
          return jsonResponse({ files: [{ id: 'root', name: 'VSR Backups' }] });
        }
        if (q.includes("name = 'automatic-backup.zip'")) {
          return jsonResponse({ files: [{ id: 'auto-file', name: 'automatic-backup.zip', modifiedTime: '2026-12-29T12:00:00.000Z' }] });
        }
        return jsonResponse({ files: [] });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files/auto-file' && url.searchParams.get('alt') === 'media') {
        return new Response(new TextEncoder().encode('downloaded-zip'), { status: 200 });
      }
      throw new Error(`Unexpected request: ${method} ${url.toString()}`);
    });

    const restored = await restoreDriveBackup();
    expect(new TextDecoder().decode(restored.bytes)).toBe('downloaded-zip');
    expect(restored.filename).toBe('automatic-backup.zip');
    expect(restored.modifiedTime).toBe('2026-12-29T12:00:00.000Z');
    expect(restored.fileId).toBe('auto-file');
  });

  it('deletes every app-created backup file and folder from Google Drive', async () => {
    const deleted: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? new URL(input) : new URL(input instanceof Request ? input.url : String(input));
      const method = init.method ?? 'GET';
      if (url.hostname === 'vsr-auth.example.com' && url.pathname === '/token') {
        return jsonResponse({ access_token: 'access-delete', expires_in: 3600 });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files' && method === 'GET') {
        const q = fileQuery(url);
        if (q.includes("mimeType = 'application/vnd.google-apps.folder'")) {
          return jsonResponse({ files: [{ id: 'root', name: 'VSR Backups' }] });
        }
        if (q.includes("'root' in parents")) {
          return jsonResponse({
            files: [
              { id: 'auto', name: 'automatic-backup.zip', mimeType: 'application/zip' },
              { id: 'snap', name: 'report-snapshots', mimeType: 'application/vnd.google-apps.folder' },
            ],
          });
        }
        if (q.includes("'snap' in parents")) {
          return jsonResponse({
            files: [
              { id: 'snap-backup', name: 'backup.zip', mimeType: 'application/zip' },
              { id: 'snap-report', name: 'weekly-report.pdf', mimeType: 'application/pdf' },
            ],
          });
        }
        return jsonResponse({ files: [] });
      }
      if (url.hostname === 'www.googleapis.com' && method === 'DELETE') {
        deleted.push(url.pathname.split('/').pop() ?? '');
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected request: ${method} ${url.toString()}`);
    });

    await deleteGoogleDriveBackups();
    expect(deleted).toEqual(['auto', 'snap-backup', 'snap-report', 'snap', 'root']);
  });

  it('reads Google account presence from the Worker status endpoint', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? new URL(input) : new URL(input instanceof Request ? input.url : String(input));
      const method = init.method ?? 'GET';
      if (url.hostname === 'vsr-auth.example.com' && url.pathname === '/status') {
        return jsonResponse({
          connected: true,
          accountId: 'account-hash-1',
          otherDevices: 2,
          otherActiveDevices: 1,
        });
      }
      if (url.hostname === 'vsr-auth.example.com' && url.pathname === '/token') {
        return jsonResponse({ access_token: 'access-presence', expires_in: 3600 });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files' && method === 'GET') {
        const q = fileQuery(url);
        if (q.includes("mimeType = 'application/vnd.google-apps.folder'")) {
          return jsonResponse({ files: [{ id: 'root', name: 'VSR Backups' }] });
        }
        if (q.includes("name = 'automatic-backup.zip'")) {
          return jsonResponse({
            files: [
              {
                id: 'auto-file',
                name: 'automatic-backup.zip',
                modifiedTime: '2026-12-29T12:00:00.000Z',
              },
            ],
          });
        }
        return jsonResponse({ files: [] });
      }
      throw new Error(`Unexpected request: ${method} ${url.toString()}`);
    });

    await expect(checkDriveConnection()).resolves.toBe('connected');
    expect(getCachedDrivePresence()).toEqual({
      accountId: 'account-hash-1',
      otherDevices: 2,
      otherActiveDevices: 1,
    });
    await expect(getDriveBackupInfo()).resolves.toMatchObject({
      connected: true,
      automaticFileId: 'auto-file',
      automaticModified: '2026-12-29T12:00:00.000Z',
      automaticFilePresent: true,
      presence: {
        accountId: 'account-hash-1',
        otherDevices: 2,
        otherActiveDevices: 1,
      },
    });
  });

  it('sends device identity and reads lease state from the Worker', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    const requests: Array<{ url: string; headers: Headers; body: string }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? new URL(input) : new URL(input instanceof Request ? input.url : String(input));
      requests.push({
        url: url.toString(),
        headers: new Headers(init.headers),
        body: String(init.body ?? ''),
      });
      if (url.hostname === 'vsr-auth.example.com' && url.pathname === '/lease') {
        const body = JSON.parse(String(init.body ?? '{}')) as { action?: string };
        if (body.action === 'release') {
          return jsonResponse({ supported: true, active: false, locked: false, released: true });
        }
        return jsonResponse({
          supported: true,
          active: body.action === 'takeover',
          locked: body.action !== 'takeover',
          expiresAt: 2_000_000_000_000,
        });
      }
      throw new Error(`Unexpected request: ${url.toString()}`);
    });

    await expect(updateDriveLease('acquire')).resolves.toEqual({
      supported: true,
      active: false,
      locked: true,
      expiresAt: 2_000_000_000_000,
    });
    await expect(updateDriveLease('takeover')).resolves.toEqual({
      supported: true,
      active: true,
      locked: false,
      expiresAt: 2_000_000_000_000,
    });
    await expect(updateDriveLease('release')).resolves.toEqual({
      supported: true,
      active: false,
      locked: false,
      released: true,
    });
    expect(values.get('vsr:device-id')).toBeTruthy();
    const leaseRequest = requests[0];
    expect(leaseRequest.headers.get('X-VSR-Device')).toBe(values.get('vsr:device-id'));
    expect(JSON.parse(leaseRequest.body)).toEqual({ action: 'acquire' });
  });

  it('treats a rejected Google grant as disconnected and network errors as unavailable', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(jsonResponse({ error: 'reauth_required' }, 401));
    await expect(verifyDriveAccess()).resolves.toBe('disconnected');

    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ access_token: 'verified-access', expires_in: 3600 }),
    );
    await expect(verifyDriveAccess()).resolves.toBe('connected');

    fetchSpy.mockRejectedValueOnce(new Error('offline'));
    await expect(verifyDriveAccess()).resolves.toBe('unavailable');
  });

  it('refreshes the access token once after a 401 response', async () => {
    let tokenCalls = 0;
    let driveGets = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? new URL(input) : new URL(input instanceof Request ? input.url : String(input));
      const method = init.method ?? 'GET';
      if (url.hostname === 'vsr-auth.example.com' && url.pathname === '/token') {
        tokenCalls += 1;
        return jsonResponse({ access_token: `token-${tokenCalls}`, expires_in: 3600 });
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files' && method === 'GET') {
        driveGets += 1;
        if (driveGets === 1) return jsonResponse({ error: { code: 401 } }, 401);
        const q = fileQuery(url);
        if (q.includes("mimeType = 'application/vnd.google-apps.folder'")) {
          return jsonResponse({ files: [{ id: 'root' }] });
        }
        if (q.includes("name = 'automatic-backup.zip'")) {
          return jsonResponse({ files: [{ id: 'auto-file', name: 'automatic-backup.zip' }] });
        }
      }
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files/auto-file' && url.searchParams.get('alt') === 'media') {
        return new Response(new TextEncoder().encode('ok'));
      }
      throw new Error(`Unexpected request: ${method} ${url.toString()}`);
    });

    const restored = await restoreDriveBackup();
    expect(new TextDecoder().decode(restored.bytes)).toBe('ok');
    expect(tokenCalls).toBe(2);
    expect(driveGets).toBe(3);
  });
});
