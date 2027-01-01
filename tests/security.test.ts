import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore -- plain JavaScript Worker module without local type declarations.
import worker, { AccountCoordinator } from '../worker/src/index.js';
import {
  BACKUP_APP_ID,
  BACKUP_VERSION,
  buildBackupArchive,
  parseBackupFile,
} from '../src/backup';
import { esc } from '../src/dom';
import { encryptionPasswordError } from '../src/password-policy';
import { buildWeeklyReportPdf, sanitizePdfText } from '../src/report';
import { normalizeData, normalizeReceiptRecord } from '../src/store';
import { sampleData, sampleReceipts } from './helpers';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function accountKeyFor(permissionId: string): string {
  return sha256(`vsr-drive-account:${permissionId}`);
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

class MockKV {
  store = new Map<string, string>();

  async get(key: string, type?: string): Promise<unknown> {
    const value = this.store.get(key);
    if (value === undefined) return null;
    return type === 'json' ? JSON.parse(value) : value;
  }

  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

class MemoryStorage {
  store = new Map<string, unknown>();

  async get(key: string): Promise<unknown> {
    const value = this.store.get(key);
    return value === undefined ? undefined : structuredClone(value);
  }

  async put(key: string, value: unknown): Promise<void> {
    this.store.set(key, structuredClone(value));
  }
}

class FakeCoordinatorNamespace {
  objects = new Map<string, unknown>();

  getByName(name: string): unknown {
    let object = this.objects.get(name);
    if (!object) {
      object = new AccountCoordinator({ storage: new MemoryStorage() }, {});
      this.objects.set(name, object);
    }
    return object;
  }
}

function makeEnv(overrides: Record<string, string> = {}) {
  return {
    OAUTH_KV: new MockKV(),
    ACCOUNT_COORDINATOR: new FakeCoordinatorNamespace(),
    GOOGLE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'test-secret',
    REDIRECT_URI: 'https://auth.example.com/oauth/callback',
    APP_ORIGIN: 'https://app.example.com',
    APP_ORIGINS: '',
    ALLOW_LOCAL_DEV: 'false',
    ...overrides,
  };
}

function setCookieValues(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  return headers.getSetCookie ? headers.getSetCookie() : [response.headers.get('set-cookie') ?? ''];
}

function cookiePair(setCookie: string): string {
  return setCookie.split(';')[0];
}

async function seedSession(
  env: ReturnType<typeof makeEnv>,
  sessionId: string,
): Promise<void> {
  await env.OAUTH_KV.put(
    `session:${sha256(sessionId)}`,
    JSON.stringify({
      refreshToken: 'refresh-token',
      createdAt: '2027-01-01T00:00:00.000Z',
      accountKey: accountKeyFor('test-user'),
    }),
  );
}

function localEntryDataOffset(bytes: Uint8Array, entryName: string): number {
  const haystack = Buffer.from(bytes);
  const nameIndex = haystack.indexOf(entryName);
  if (nameIndex < 30) throw new Error('Entry not found in archive');
  const localStart = nameIndex - 30;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(localStart, true) !== 0x04034b50) {
    throw new Error('Missing local file header');
  }
  const nameLength = view.getUint16(localStart + 26, true);
  const extraLength = view.getUint16(localStart + 28, true);
  return localStart + 30 + nameLength + extraLength;
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) files.push(...sourceFiles(path));
    else if (path.endsWith('.ts')) files.push(path);
  }
  return files;
}

describe('output escaping and input normalization', () => {
  it('escapes HTML and attribute metacharacters', () => {
    expect(esc(`<img src=x onerror="alert('x')">&`)).toBe(
      '&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;',
    );
    expect(esc('"></script><script>alert(1)</script>')).toBe(
      '&quot;&gt;&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;',
    );
  });

  it('rejects active or non-image receipt data URLs', () => {
    const base = { id: 'x', name: 'x', createdAt: '' };
    expect(
      normalizeReceiptRecord({ ...base, dataUrl: 'javascript:alert(1)' }),
    ).toBeNull();
    expect(
      normalizeReceiptRecord({
        ...base,
        dataUrl: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+',
      }),
    ).toBeNull();
    expect(
      normalizeReceiptRecord({
        ...base,
        dataUrl: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      }),
    ).toBeNull();
    expect(
      normalizeReceiptRecord({
        ...base,
        dataUrl: 'data:image/png;base64,AAAA',
      }),
    ).not.toBeNull();
  });

  it('does not pollute object prototypes during data restore', () => {
    const malicious = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"settings":{"storeName":"Safe"}}',
    );
    const normalized = normalizeData(malicious);
    expect(normalized.settings.storeName).toBe('Safe');
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });
});

describe('backup confidentiality and archive safety', () => {
  it('encrypts backup contents and rejects tampering and wrong passwords', async () => {
    const data = sampleData();
    data.settings.storeName = 'Sensitive Store Name';
    data.settings.pdfPassword = 'local-pdf-password';
    const password = 'correct horse battery staple 42!';
    const bytes = await buildBackupArchive(
      data,
      sampleReceipts(),
      new Date('2027-01-01T00:00:00.000Z'),
      password,
    );

    const raw = Buffer.from(bytes).toString('latin1');
    expect(raw).not.toContain('Sensitive Store Name');
    expect(raw).not.toContain(password);
    expect(raw).not.toContain('local-pdf-password');

    await expect(parseBackupFile(bytes, 'backup.zip')).rejects.toThrow(/encrypted/i);
    await expect(parseBackupFile(bytes, 'backup.zip', 'wrong password')).rejects.toThrow(
      /incorrect/i,
    );

    const tampered = bytes.slice();
    // Flip a ciphertext byte after the 12-byte AES-GCM IV.
    tampered[localEntryDataOffset(bytes, 'encrypted/backup.json') + 12 + 20] ^= 0x01;
    await expect(parseBackupFile(tampered, 'backup.zip', password)).rejects.toThrow(
      /incorrect/i,
    );

    const restored = await parseBackupFile(bytes, 'backup.zip', password);
    expect(restored.data.settings.pdfPassword).toBe(password);
    expect(restored.data.settings.storeName).toBe('Sensitive Store Name');
  });

  it('rejects traversal archive entries and oversized declarations', async () => {
    const manifest = {
      app: BACKUP_APP_ID,
      version: BACKUP_VERSION,
      exportedAt: '2027-01-01T00:00:00.000Z',
      data: { settings: { storeName: 'Safe Store' } },
      receipts: [],
    };
    const traversal = zipSync(
      {
        'backup.json': strToU8(JSON.stringify(manifest)),
        '../escape.txt': strToU8('ignored'),
        'images/../../escape.png': strToU8('ignored'),
      },
      { level: 0 },
    );
    await expect(parseBackupFile(traversal, 'backup.zip')).rejects.toThrow(/could not be read/i);

    const oversized = zipSync(
      { 'backup.json': strToU8(JSON.stringify(manifest)) },
      { level: 0 },
    );
    const centralSignature = [0x50, 0x4b, 0x01, 0x02];
    let central = -1;
    for (let index = 0; index < oversized.length - 4; index += 1) {
      if (centralSignature.every((byte, offset) => oversized[index + offset] === byte)) {
        central = index;
        break;
      }
    }
    expect(central).toBeGreaterThan(-1);
    const patched = oversized.slice();
    new DataView(patched.buffer).setUint32(central + 24, 300_000_000, true);
    await expect(parseBackupFile(patched, 'bomb.zip')).rejects.toThrow(/too large/i);
  });
});

describe('report PDF safety', () => {
  it('encrypts report PDFs with AES-256 and keeps private fields out of plaintext', async () => {
    const data = sampleData();
    data.settings.pdfPassword = 'Strong-PDF-Password-42!';
    data.settings.storeName = 'Private Store Name';
    const bytes = await buildWeeklyReportPdf(data, '2026-12-21', { encrypt: true });
    const raw = Buffer.from(bytes).toString('latin1');
    expect(raw).toContain('/Encrypt');
    expect(raw).toContain('/AESV3');
    expect(raw).not.toContain('/RC4');
    expect(raw).not.toContain('Private Store Name');
    expect(raw).not.toContain('Strong-PDF-Password-42!');
  });

  it('strips control and bidi-override characters from PDF text', () => {
    expect(sanitizePdfText('Safe\u202Etext\u0000\r\nNext')).toBe('Safe?text\nNext');
  });
});

describe('source hardening checks', () => {
  it('does not use dynamic code evaluation in app source', () => {
    for (const file of sourceFiles('src')) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/\beval\s*\(/);
      expect(source, file).not.toMatch(/\bnew\s+Function\s*\(/);
      expect(source, file).not.toContain('document.write(');
    }
  });

  it('does not persist URL session tokens or embed inline scripts in the OAuth callback page', () => {
    const html = readFileSync('public/oauth-callback.html', 'utf8');
    expect(html).not.toMatch(/<script(?:\s[^>]*)?>[^<]/);
    const callback = readFileSync('public/oauth-callback.js', 'utf8');
    expect(callback).not.toContain('localStorage');
    expect(callback).not.toMatch(/\.get\(['"]session['"]\)/);
    expect(callback).toContain("hashParams.get('code')");
    expect(callback).not.toMatch(/\.get\(['"]session['"]\)/);
  });

  it('rejects weak encryption passwords but accepts strong passphrases', () => {
    for (const weak of [
      '',
      '   ',
      '1234',
      '123456789012',
      'password',
      'password1234',
      'aaaaaaaaaaaa',
      'abcabcabcabc',
      '12345678',
    ]) {
      expect(encryptionPasswordError(weak), JSON.stringify(weak)).not.toBeNull();
    }
    for (const strong of [
      'correct horse battery staple',
      'Strong-Backup-Pass-42!',
      'Viktor2027Store!',
    ]) {
      expect(encryptionPasswordError(strong), strong).toBeNull();
    }
  });

  it('marks every new-tab link with noopener', () => {
    const files = [
      'connect.html',
      'index.html',
      'public/privacy.html',
      'public/terms.html',
    ];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const tag of source.match(/<a\b[^>]*target="_blank"[^>]*>/g) ?? []) {
        expect(tag, `${file}: ${tag}`).toMatch(/rel="[^"]*noopener/);
      }
    }
  });
});

describe('OAuth broker security controls', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('restricts status, token headers, lease and disconnect to allowed origins', async () => {
    const env = makeEnv();
    const sessionId = 'session-token-1234567890abcdef';
    await seedSession(env, sessionId);

    const evilStatus = await worker.fetch(
      new Request('https://auth.example.com/status', {
        headers: {
          Origin: 'https://evil.example',
          'X-VSR-Session': sessionId,
        },
      }),
      env,
    );
    expect(evilStatus.status).toBe(403);
    await expect(evilStatus.json()).resolves.toEqual({ error: 'origin_not_allowed' });
    expect(evilStatus.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const headerOnlyStatus = await worker.fetch(
      new Request('https://auth.example.com/status', {
        headers: {
          Origin: 'https://app.example.com',
          'X-VSR-Session': sessionId,
        },
      }),
      env,
    );
    await expect(headerOnlyStatus.json()).resolves.toEqual({ connected: false });

    const allowedStatus = await worker.fetch(
      new Request('https://auth.example.com/status', {
        headers: {
          Cookie: `vsr_drive_session=${sessionId}`,
          Origin: 'https://app.example.com',
        },
      }),
      env,
    );
    await expect(allowedStatus.json()).resolves.toMatchObject({ connected: true });
    expect(allowedStatus.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://app.example.com',
    );
    expect(allowedStatus.headers.get('Access-Control-Allow-Credentials')).toBe('true');

    const preflight = await worker.fetch(
      new Request('https://auth.example.com/status', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://evil.example',
          'Access-Control-Request-Method': 'GET',
        },
      }),
      env,
    );
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const evilLease = await worker.fetch(
      new Request('https://auth.example.com/lease', {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          'X-VSR-Session': sessionId,
          'X-VSR-Device': 'device-1234567890',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'acquire' }),
      }),
      env,
    );
    expect(evilLease.status).toBe(403);

    const evilDisconnect = await worker.fetch(
      new Request('https://auth.example.com/disconnect', {
        method: 'POST',
        headers: { Origin: 'https://evil.example', Cookie: `vsr_drive_session=${sessionId}` },
      }),
      env,
    );
    expect(evilDisconnect.status).toBe(403);
  });

  it('rejects invalid or replayed OAuth state and uses secure cookies', async () => {
    const env = makeEnv();
    const denied = await worker.fetch(
      new Request('https://auth.example.com/oauth/callback?code=abc&state=wrong', {
        headers: { Cookie: 'vsr_drive_state=wrong-cookie' },
      }),
      env,
    );
    expect(denied.headers.get('Location')).toBe(
      'https://app.example.com/oauth-callback.html?status=error&detail=invalid_state',
    );

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const body = String(init.body ?? '');
      if (url === 'https://oauth2.googleapis.com/token' && body.includes('authorization_code')) {
        return jsonResponse({
          refresh_token: 'refresh-token',
          access_token: 'first-access',
          expires_in: 3600,
        });
      }
      if (url.startsWith('https://www.googleapis.com/drive/v3/about')) {
        return jsonResponse({ user: { permissionId: 'user-1' } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const start = await worker.fetch(new Request('https://auth.example.com/auth/start'), env);
    const state = new URL(start.headers.get('Location') ?? '').searchParams.get('state') ?? '';
    const stateCookie =
      setCookieValues(start).find((value) => value.startsWith('vsr_drive_state=')) ?? '';
    expect(stateCookie).toMatch(/HttpOnly/i);
    expect(stateCookie).toMatch(/Secure/i);
    expect(stateCookie).toMatch(/SameSite=Lax/i);
    expect(stateCookie).not.toMatch(/Domain=/i);

    const callback = await worker.fetch(
      new Request(`https://auth.example.com/oauth/callback?code=abc&state=${state}`, {
        headers: { Cookie: cookiePair(stateCookie) },
      }),
      env,
    );
    expect(callback.status).toBe(302);
    const sessionCookie =
      setCookieValues(callback).find((value) => value.startsWith('vsr_drive_session=')) ?? '';
    expect(sessionCookie).toMatch(/HttpOnly/i);
    expect(sessionCookie).toMatch(/Secure/i);
    expect(sessionCookie).toMatch(/SameSite=Lax/i);
    expect(sessionCookie).not.toMatch(/Domain=/i);

    const replay = await worker.fetch(
      new Request(`https://auth.example.com/oauth/callback?code=abc&state=${state}`, {
        headers: { Cookie: cookiePair(stateCookie) },
      }),
      env,
    );
    expect(replay.headers.get('Location')).toContain('detail=invalid_state');
  });

  it('falls back to the configured app origin for unapproved redirect origins', async () => {
    const env = makeEnv();
    const start = await worker.fetch(
      new Request(
        'https://auth.example.com/auth/start?origin=https%3A%2F%2Fevil.example',
      ),
      env,
    );
    const state = new URL(start.headers.get('Location') ?? '').searchParams.get('state') ?? '';
    const stored = (await env.OAUTH_KV.get(`state:${state}`, 'json')) as { origin?: string };
    expect(stored.origin).toBe('https://app.example.com');
  });
});
