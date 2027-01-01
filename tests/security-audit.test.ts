/**
 * Live security vulnerability / exploit audit for a deployed VSR instance.
 *
 * Run with: npm run test:security
 * Skipped by default so the normal unit suite stays offline and deterministic.
 * A failing test here means the audited deployment is exposed to that issue.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { buildBackupArchive, parseBackupFile } from '../src/backup';
import { buildWeeklyReportPdf } from '../src/report';
import { sampleData } from './helpers';

const runAudit = process.env.SECURITY_AUDIT === '1';
const audit = runAudit ? describe : describe.skip;

const APP_URL = (process.env.VSR_AUDIT_APP_URL ?? 'https://vsr.onewildviktor.uk').replace(
  /\/+$/,
  '',
);
const AUTH_URL = (process.env.VSR_AUDIT_AUTH_URL ?? 'https://vsr-auth.onewildviktor.uk').replace(
  /\/+$/,
  '',
);

const REQUEST_TIMEOUT = AbortSignal.timeout(20_000);
const AUDIT_TOKEN = 'attacker-session-fixation-audit-1234567890';

async function fetchPage(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${APP_URL}${path}`, {
    redirect: 'manual',
    signal: REQUEST_TIMEOUT,
    ...init,
  });
}

async function fetchAuth(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${AUTH_URL}${path}`, {
    redirect: 'manual',
    signal: REQUEST_TIMEOUT,
    ...init,
  });
}

audit('live security audit', () => {
  it('serves baseline browser security headers', async () => {
    for (const path of ['/', '/connect.html', '/oauth-callback.html', '/privacy.html']) {
      const response = await fetchPage(path);
      expect(response.status, path).toBe(200);
      const headers = response.headers;
      expect(headers.get('strict-transport-security'), path).toMatch(/max-age=\d+/);
      expect(headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(headers.get('x-frame-options'), path).toBe('DENY');
      expect(headers.get('referrer-policy'), path).toBe('no-referrer');
    }
  });

  it('sends a Content-Security-Policy on app pages', async () => {
    for (const path of ['/', '/connect.html', '/oauth-callback.html']) {
      const response = await fetchPage(path);
      const csp = response.headers.get('content-security-policy');
      expect.soft(csp, `${path} is missing Content-Security-Policy`).toBeTruthy();
      if (!csp) continue;
      expect.soft(csp, `${path} CSP should restrict scripts`).toMatch(/script-src|default-src/);
      expect.soft(csp, `${path} CSP should deny framing`).toMatch(/frame-ancestors\s+'none'/);
    }
  });

  it('sends a Permissions-Policy disabling unused capabilities', async () => {
    for (const path of ['/', '/connect.html']) {
      const response = await fetchPage(path);
      const policy = response.headers.get('permissions-policy');
      expect.soft(policy, `${path} is missing Permissions-Policy`).toBeTruthy();
      if (!policy) continue;
      for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'usb']) {
        expect.soft(policy, `${path} should disable ${feature}`).toContain(`${feature}=()`);
      }
    }
  });

  it('restricts auth worker CORS to the production app origin', async () => {
    const allowed = await fetchAuth('/status', {
      headers: { Origin: APP_URL },
    });
    expect(allowed.headers.get('access-control-allow-origin')).toBe(APP_URL);
    expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');
    expect(allowed.headers.get('vary')).toMatch(/Origin/i);
    expect(allowed.headers.get('cache-control')).toBe('no-store');

    const evil = await fetchAuth('/status', { headers: { Origin: 'https://evil.example' } });
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();

    const evilPreflight = await fetchAuth('/status', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'GET',
      },
    });
    expect(evilPreflight.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('rejects local development origins in the production auth worker', async () => {
    for (const origin of [
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'http://192.168.3.5:5173',
      'http://localhost:4173',
    ]) {
      const response = await fetchAuth('/status', { headers: { Origin: origin } });
      expect
        .soft(response.headers.get('access-control-allow-origin'), `${origin} was accepted in production CORS`)
        .toBeNull();
    }
  });

  it('sets secure cookies and rejects invalid OAuth state', async () => {
    const callback = await fetchAuth('/oauth/callback?code=x&state=y');
    expect(callback.status).toBe(302);
    const location = callback.headers.get('location') ?? '';
    expect(location.startsWith(`${APP_URL}/oauth-callback.html`)).toBe(true);
    expect(location).toContain('status=error');
    expect(location).toContain('detail=invalid_state');
    const setCookie = callback.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).not.toMatch(/Domain=/i);
  });

  it('redirects OAuth start to Google and ignores untrusted origin parameters', async () => {
    const response = await fetchAuth(
      '/auth/start?origin=https%3A%2F%2Fevil.example',
    );
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location') ?? '');
    expect(location.origin).toBe('https://accounts.google.com');
    expect(location.searchParams.get('scope')).toBe(
      'https://www.googleapis.com/auth/drive.file',
    );
    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/vsr_drive_state=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
  });

  it('does not accept a session token injected via the OAuth callback URL', async () => {
    const html = await (await fetchPage('/oauth-callback.html')).text();
    const scriptPath = /<script[^>]*src=["']\.?\/([^"']*oauth-callback[^"']*)["']/.exec(html)?.[1];
    const inlineScript = scriptPath
      ? await (await fetchPage(`/${scriptPath}`)).text()
      : [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
          .map((match) => match[1])
          .find((script) => script.includes('localStorage'));
    expect(inlineScript).toBeTruthy();

    const stored = new Map<string, string>();
    const targetUrl = `${APP_URL}/oauth-callback.html?status=connected&session=${AUDIT_TOKEN}`;
    const windowStub = {
      location: {
        search: `?status=connected&session=${AUDIT_TOKEN}`,
        hash: '',
        href: targetUrl,
        origin: APP_URL,
      },
      localStorage: {
        setItem: (key: string, value: string) => stored.set(key, value),
      },
      history: { replaceState: () => undefined },
      opener: null,
      setTimeout: () => 0,
      close: () => undefined,
    };
    runInNewContext(inlineScript!, {
      URLSearchParams,
      URL,
      window: windowStub,
    });
    expect
      .soft(
        stored.get('vsr:drive:local-session'),
        'oauth-callback.html stored an attacker-supplied session token from the URL',
      )
      .toBeUndefined();
  });

  it('does not adopt session tokens from connect.html query or hash parameters', async () => {
    const connectHtml = await (await fetchPage('/connect.html')).text();
    const bundlePath = /src="\.\/(assets\/connect-[^"]+\.js)"/.exec(connectHtml)?.[1];
    expect(bundlePath).toBeTruthy();
    const bundle = await (await fetchPage(`/${bundlePath}`)).text();
    expect
      .soft(
        bundle,
        'connect.html bundle still reads a session token from the URL',
      )
      .not.toMatch(/\.get\([`"']session[`"']\)/);
  });

  it('rejects weak encryption passwords for backups', async () => {
    for (const weak of ['a', '1234', 'password', '12345678']) {
      let accepted = true;
      try {
        await buildBackupArchive(sampleData(), [], new Date('2027-01-01T00:00:00.000Z'), weak);
      } catch {
        accepted = false;
      }
      expect.soft(accepted, `backup export accepted weak password ${JSON.stringify(weak)}`).toBe(
        false,
      );
    }
  });

  it('rejects weak encryption passwords for PDF reports', async () => {
    const data = sampleData();
    data.settings.pdfPassword = '1234';
    let accepted = true;
    try {
      await buildWeeklyReportPdf(data, '2026-12-21', { encrypt: true });
    } catch {
      accepted = false;
    }
    expect.soft(accepted, 'PDF export accepted a four-digit password').toBe(false);
  });

  it('uses a cracking-resistant password KDF for backups', () => {
    const source = readFileSync(new URL('../src/backup.ts', import.meta.url), 'utf8');
    const iterations = Number(
      /export const BACKUP_KDF_ITERATIONS = ([\d_]+);/.exec(source)?.[1].replace(/_/g, ''),
    );
    expect.soft(iterations, 'backup PBKDF2 iteration count is too low').toBeGreaterThanOrEqual(
      600_000,
    );
    expect.soft(source).toContain("const BACKUP_KDF_NAME = 'PBKDF2-HMAC-SHA256';");
    expect.soft(source).toContain("const BACKUP_KDF_HASH = 'SHA-256';");
    expect.soft(source, 'new backups must not use zip.js password encryption').not.toContain(
      'encryptionStrength',
    );
  });

  it(
    'resists offline brute-force of a four-digit backup PIN',
    async () => {
      let bytes: Uint8Array;
      try {
        bytes = await buildBackupArchive(sampleData(), [], new Date('2027-01-01T00:00:00.000Z'), '1234');
      } catch {
        return;
      }
      const startedAt = performance.now();
      let attempts = 0;
      let cracked = false;
      for (let guess = 0; guess <= 1234; guess += 1) {
        attempts += 1;
        try {
          await parseBackupFile(bytes, 'backup.zip', String(guess).padStart(4, '0'));
          cracked = true;
          break;
        } catch {
          // wrong password; keep guessing
        }
      }
      const elapsed = performance.now() - startedAt;
      expect
        .soft(
          cracked,
          `recovered encrypted backup PIN 1234 in ${elapsed.toFixed(0)}ms after ${attempts} guesses (${(attempts / (elapsed / 1000)).toFixed(0)} guesses/s)`,
        )
        .toBe(false);
    },
    20_000,
  );

  it('keeps backup import resource limits bounded', () => {
    const backupSource = readFileSync(new URL('../src/backup.ts', import.meta.url), 'utf8');
    const overlaySource = readFileSync(
      new URL('../src/backup-overlay.ts', import.meta.url),
      'utf8',
    );
    const wizardSource = readFileSync(
      new URL('../src/setup-wizard.ts', import.meta.url),
      'utf8',
    );
    const numeric = (match: RegExpExecArray | null): number =>
      Number((match?.[1] ?? '').replace(/_/g, ''));

    const entryLimit = numeric(/MAX_ARCHIVE_ENTRY_BYTES = ([\d_]+)/.exec(backupSource));
    const totalLimit = numeric(/MAX_ARCHIVE_TOTAL_BYTES = ([\d_]+)/.exec(backupSource));
    const uiLimits = [...`${overlaySource}\n${wizardSource}`.matchAll(/bytes\.length > ([\d_]+)/g)].map(
      (match) => Number(match[1].replace(/_/g, '')),
    );

    expect.soft(entryLimit, 'archive entry limit is excessive').toBeLessThanOrEqual(25_000_000);
    expect.soft(totalLimit, 'archive total limit is excessive').toBeLessThanOrEqual(50_000_000);
    expect(uiLimits.length).toBeGreaterThan(0);
    for (const limit of uiLimits) {
      expect.soft(limit, 'UI accepts excessively large backup files').toBeLessThanOrEqual(
        25_000_000,
      );
    }
  });

  it('has no known production dependency vulnerabilities', () => {
    const output = execFileSync('npm', ['audit', '--omit=dev', '--json'], {
      cwd: new URL('..', import.meta.url),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const audit = JSON.parse(output) as {
      metadata?: { vulnerabilities?: { total?: number } };
    };
    expect(audit.metadata?.vulnerabilities?.total ?? -1).toBe(0);
  });

  it('has no known dependency advisories in the full dependency tree', () => {
    let output = '';
    try {
      output = execFileSync('npm', ['audit', '--json'], {
        cwd: new URL('..', import.meta.url),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch (error) {
      const stdout = (error as { stdout?: string }).stdout;
      output = stdout ?? '';
    }
    const audit = JSON.parse(output) as {
      metadata?: { vulnerabilities?: { total?: number; moderate?: number; high?: number; critical?: number } };
    };
    expect.soft(audit.metadata?.vulnerabilities?.total ?? -1, 'npm audit reports known advisories').toBe(0);
  });
});
