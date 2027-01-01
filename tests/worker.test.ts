import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore -- the Cloudflare Worker is a plain JavaScript module with no local type declarations.
import worker, { AccountCoordinator } from '../worker/src/index.js';

const ABOUT_URL = 'https://www.googleapis.com/drive/v3/about?fields=user(permissionId)';

function accountKeyFor(permissionId: string): string {
  return createHash('sha256').update(`vsr-drive-account:${permissionId}`).digest('hex');
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

class MockKV {
  store = new Map<string, string>();
  putCalls: Array<{ key: string; options?: { expirationTtl?: number } }> = [];

  async get(key: string, type?: string): Promise<unknown> {
    const value = this.store.get(key);
    if (value === undefined) return null;
    return type === 'json' ? JSON.parse(value) : value;
  }

  async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
    this.store.set(key, value);
    this.putCalls.push({ key, options });
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async list(options: { prefix?: string; cursor?: string } = {}): Promise<{
    keys: Array<{ name: string }>;
    list_complete: boolean;
  }> {
    const prefix = options.prefix ?? '';
    return {
      keys: [...this.store.keys()]
        .filter((key) => key.startsWith(prefix))
        .sort()
        .map((name) => ({ name })),
      list_complete: true,
    };
  }
}

class MemoryStorage {
  store = new Map<string, unknown>();
  alarmAt: number | undefined;

  async get(key: string): Promise<unknown> {
    const value = this.store.get(key);
    return value === undefined ? undefined : structuredClone(value);
  }

  async put(key: string, value: unknown): Promise<void> {
    this.store.set(key, structuredClone(value));
  }

  async setAlarm(time: number | Date): Promise<void> {
    this.alarmAt = typeof time === 'number' ? time : time.getTime();
  }

  async deleteAlarm(): Promise<void> {
    this.alarmAt = undefined;
  }
}

class FakeWebSocket {
  readyState = 1;
  sent: string[] = [];
  attachment: unknown = null;
  closed = false;

  send(message: string): void {
    this.sent.push(message);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }

  deserializeAttachment(): unknown {
    return this.attachment === null ? null : structuredClone(this.attachment);
  }
}

class FakeSocketContext {
  storage = new MemoryStorage();
  sockets: FakeWebSocket[] = [];

  acceptWebSocket(ws: FakeWebSocket): void {
    this.sockets.push(ws);
  }

  getWebSockets(): FakeWebSocket[] {
    return this.sockets;
  }
}

function sentMessages(ws: FakeWebSocket): Array<Record<string, unknown>> {
  return ws.sent.map((message) => JSON.parse(message) as Record<string, unknown>);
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

function makeEnv() {
  return {
    OAUTH_KV: new MockKV(),
    ACCOUNT_COORDINATOR: new FakeCoordinatorNamespace(),
    GOOGLE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'test-secret',
    REDIRECT_URI: 'https://auth.example.com/oauth/callback',
    APP_ORIGIN: 'https://app.example.com',
    APP_ORIGINS: 'http://localhost:5173,http://127.0.0.1:5173',
    COOKIE_DOMAIN: '.example.com',
  };
}

const DEVICE_A = 'device-a-1234567890';
const DEVICE_B = 'device-b-1234567890';
const DEVICE_C = 'device-c-1234567890';

function postLease(
  env: ReturnType<typeof makeEnv>,
  cookie: string,
  deviceId: string,
  action: string,
): Promise<Response> {
  return worker.fetch(
    new Request('https://auth.example.com/lease', {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'X-VSR-Device': deviceId,
        Origin: 'https://app.example.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action }),
    }),
    env,
  );
}

function setCookieValues(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  return headers.getSetCookie ? headers.getSetCookie() : [response.headers.get('set-cookie') ?? ''];
}

function cookiePair(setCookie: string): string {
  return setCookie.split(';')[0];
}

async function connectViaPopup(
  env: ReturnType<typeof makeEnv>,
  code: string,
): Promise<{ response: Response; cookie: string }> {
  const start = await worker.fetch(new Request('https://auth.example.com/auth/start'), env);
  const state = new URL(start.headers.get('Location') ?? '').searchParams.get('state') ?? '';
  const stateCookie =
    setCookieValues(start).find((value) => value.startsWith('vsr_drive_state=')) ?? '';
  const response = await worker.fetch(
    new Request(
      `https://auth.example.com/oauth/callback?code=${encodeURIComponent(code)}&state=${state}`,
      { headers: { Cookie: cookiePair(stateCookie) } },
    ),
    env,
  );
  const sessionCookie =
    setCookieValues(response).find((value) => value.startsWith('vsr_drive_session=')) ?? '';
  return { response, cookie: cookiePair(sessionCookie) };
}

describe('OAuth token broker worker', () => {
  afterEach(() => vi.restoreAllMocks());

  it('starts Google OAuth with offline access and the drive.file scope', async () => {
    const env = makeEnv();
    const response = await worker.fetch(
      new Request('https://auth.example.com/auth/start', {
        headers: { Origin: 'https://app.example.com' },
      }),
      env,
    );
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('Location') ?? '');
    expect(location.origin).toBe('https://accounts.google.com');
    expect(location.searchParams.get('client_id')).toBe(env.GOOGLE_CLIENT_ID);
    expect(location.searchParams.get('redirect_uri')).toBe(env.REDIRECT_URI);
    expect(location.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
    expect(location.searchParams.get('access_type')).toBe('offline');
    expect(location.searchParams.get('prompt')).toBe('consent');
    const state = location.searchParams.get('state');
    expect(state).toBeTruthy();
    expect(env.OAUTH_KV.store.has(`state:${state}`)).toBe(true);
    expect(setCookieValues(response).some((value) => value.startsWith('vsr_drive_state='))).toBe(true);
  });

  it('exchanges the code, stores the refresh token, and serves access tokens', async () => {
    const env = makeEnv();
    const tokenCalls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const body = String(init.body ?? '');
      tokenCalls.push(`${url} ${body}`);
      if (url === 'https://oauth2.googleapis.com/token' && body.includes('grant_type=authorization_code')) {
        return new Response(JSON.stringify({ refresh_token: 'refresh-token-1', access_token: 'first-access', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://oauth2.googleapis.com/token' && body.includes('grant_type=refresh_token')) {
        expect(body).toContain('refresh_token=refresh-token-1');
        return new Response(JSON.stringify({ access_token: 'fresh-access', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === ABOUT_URL) {
        expect(new Headers(init.headers).get('Authorization')).toBe('Bearer first-access');
        return jsonResponse({ user: { permissionId: 'user-1' } });
      }
      if (url === 'https://oauth2.googleapis.com/revoke') {
        return new Response('', { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const start = await worker.fetch(new Request('https://auth.example.com/auth/start'), env);
    const state = new URL(start.headers.get('Location') ?? '').searchParams.get('state') ?? '';
    const stateCookie = setCookieValues(start).find((value) => value.startsWith('vsr_drive_state=')) ?? '';
    const callback = await worker.fetch(
      new Request(`https://auth.example.com/oauth/callback?code=abc&state=${state}`, {
        headers: { Cookie: cookiePair(stateCookie) },
      }),
      env,
    );
    expect(callback.status).toBe(302);
    const callbackLocation = new URL(callback.headers.get('Location') ?? '');
    expect(callbackLocation.origin).toBe('https://app.example.com');
    expect(callbackLocation.pathname).toBe('/auth-api/session');
    const callbackCode = callbackLocation.searchParams.get('code') ?? '';
    expect(callbackCode).toBeTruthy();
    expect(callbackLocation.searchParams.get('session')).toBeNull();
    expect(callbackLocation.hash).toBe('');
    const sessionCookie = setCookieValues(callback).find((value) =>
      value.startsWith('vsr_drive_session='),
    );
    expect(sessionCookie).toBeTruthy();
    expect(sessionCookie).not.toMatch(/;\s*Domain=/i);
    expect(sessionCookie).toMatch(/HttpOnly/i);
    expect(sessionCookie).toMatch(/Secure/i);
    expect(sessionCookie).toMatch(/SameSite=Lax/i);
    const sessionPut = env.OAUTH_KV.putCalls.find((call) => call.key.startsWith('session:'));
    expect(sessionPut?.options).toEqual({ expirationTtl: 60 * 60 * 24 * 365 });
    const exchangePut = env.OAUTH_KV.putCalls.find((call) => call.key.startsWith('exchange:'));
    expect(exchangePut?.options).toEqual({ expirationTtl: 120 });
    expect(env.OAUTH_KV.store.size).toBe(2);
    const exchange = await worker.fetch(
      new Request(`https://app.example.com/auth-api/session?code=${encodeURIComponent(callbackCode)}`),
      env,
    );
    expect(exchange.status).toBe(302);
    const appLocation = new URL(exchange.headers.get('Location') ?? '');
    expect(appLocation.origin).toBe('https://app.example.com');
    expect(appLocation.pathname).toBe('/oauth-callback.html');
    expect(appLocation.searchParams.get('status')).toBe('connected');
    const appCookie = setCookieValues(exchange).find((value) =>
      value.startsWith('vsr_drive_session='),
    );
    expect(appCookie).toBeTruthy();
    expect(appCookie).toMatch(/HttpOnly/i);
    expect(appCookie).toMatch(/Secure/i);
    expect(appCookie).toMatch(/SameSite=Lax/i);
    expect(appCookie).not.toMatch(/;\s*Domain=/i);
    expect(env.OAUTH_KV.store.size).toBe(1);

    const replayExchange = await worker.fetch(
      new Request(`https://app.example.com/auth-api/session?code=${encodeURIComponent(callbackCode)}`),
      env,
    );
    expect(replayExchange.status).toBe(302);
    expect(new URL(replayExchange.headers.get('Location') ?? '').pathname).toBe('/connect.html');
    expect(new URL(replayExchange.headers.get('Location') ?? '').searchParams.get('detail')).toBe(
      'invalid_code',
    );
    expect(replayExchange.headers.get('Set-Cookie')).toBeNull();

    const cookie = cookiePair(sessionCookie ?? '');
    const status = await worker.fetch(
      new Request('https://auth.example.com/status', {
        headers: {
          Cookie: cookie,
          'X-VSR-Device': DEVICE_A,
          Origin: 'https://app.example.com',
        },
      }),
      env,
    );
    await expect(status.json()).resolves.toEqual({
      connected: true,
      accountId: accountKeyFor('user-1'),
      otherDevices: 0,
      otherActiveDevices: 0,
    });
    expect(status.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example.com');
    expect(status.headers.get('Access-Control-Allow-Credentials')).toBe('true');

    const token = await worker.fetch(
      new Request('https://auth.example.com/token', {
        headers: { Cookie: cookie, Origin: 'https://app.example.com' },
      }),
      env,
    );
    expect(token.status).toBe(200);
    await expect(token.json()).resolves.toEqual({ access_token: 'fresh-access', expires_in: 3600 });
    expect(token.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example.com');

    const blockedDisconnect = await worker.fetch(
      new Request('https://auth.example.com/disconnect', {
        method: 'POST',
        headers: { Cookie: cookie, Origin: 'https://evil.example' },
      }),
      env,
    );
    expect(blockedDisconnect.status).toBe(403);
    expect(env.OAUTH_KV.store.size).toBe(1);

    const disconnect = await worker.fetch(
      new Request('https://auth.example.com/disconnect', {
        method: 'POST',
        headers: { Cookie: cookie, Origin: 'https://app.example.com' },
      }),
      env,
    );
    expect(disconnect.status).toBe(200);
    await expect(disconnect.json()).resolves.toEqual({ ok: true });
    expect(env.OAUTH_KV.store.size).toBe(0);
    expect(tokenCalls.some((call) => call.includes('grant_type=refresh_token'))).toBe(true);
    expect(tokenCalls.some((call) => call.includes('https://oauth2.googleapis.com/revoke'))).toBe(false);
    expect(tokenCalls.some((call) => call.startsWith(ABOUT_URL))).toBe(true);
  });

  it('ignores local development origins and session headers when explicitly disabled', async () => {
    const env = { ...makeEnv(), ALLOW_LOCAL_DEV: 'false' };
    const start = await worker.fetch(
      new Request('https://auth.example.com/auth/start?origin=http%3A%2F%2Flocalhost%3A5173'),
      env,
    );
    const state = new URL(start.headers.get('Location') ?? '').searchParams.get('state') ?? '';
    const storedState = await env.OAUTH_KV.get(`state:${state}`, 'json');
    expect(storedState).toEqual({
      createdAt: expect.any(Number),
      origin: 'https://app.example.com',
      mode: 'popup',
    });

    const status = await worker.fetch(
      new Request('https://auth.example.com/status', {
        headers: { 'X-VSR-Session': 'a'.repeat(32), Origin: 'http://localhost:5173' },
      }),
      env,
    );
    expect(status.status).toBe(403);
    await expect(status.json()).resolves.toEqual({ error: 'origin_not_allowed' });
    expect(status.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const productionHeader = await worker.fetch(
      new Request('https://auth.example.com/status', {
        headers: { 'X-VSR-Session': 'a'.repeat(32), Origin: 'https://app.example.com' },
      }),
      env,
    );
    await expect(productionHeader.json()).resolves.toEqual({ connected: false });

    const preflight = await worker.fetch(
      new Request('https://auth.example.com/token', {
        method: 'OPTIONS',
        headers: { Origin: 'http://localhost:5173' },
      }),
      env,
    );
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('fails closed for local origins unless ALLOW_LOCAL_DEV is explicitly true', async () => {
    const env = {
      ...makeEnv(),
      ALLOW_LOCAL_DEV: '',
      APP_ORIGINS:
        'http://localhost:5173,https://localhost:5173,http://127.0.0.1:4173,http://192.168.3.5:5173',
    };
    for (const origin of [
      'http://localhost:5173',
      'https://localhost:5173',
      'http://127.0.0.1:4173',
      'http://192.168.3.5:5173',
    ]) {
      const status = await worker.fetch(
        new Request('https://auth.example.com/status', { headers: { Origin: origin } }),
        env,
      );
      expect(status.status, origin).toBe(403);
      expect(status.headers.get('Access-Control-Allow-Origin'), origin).toBeNull();

      const preflight = await worker.fetch(
        new Request('https://auth.example.com/status', {
          method: 'OPTIONS',
          headers: { Origin: origin },
        }),
        env,
      );
      expect(preflight.headers.get('Access-Control-Allow-Origin'), origin).toBeNull();
    }
  });

  it('binds local development exchange codes to one origin and consumes them once', async () => {
    const env = { ...makeEnv(), ALLOW_LOCAL_DEV: 'true' };
    const sessionId = 'local-exchange-session-1234567890';
    await env.OAUTH_KV.put(
      `session:${createHash('sha256').update(sessionId).digest('hex')}`,
      JSON.stringify({ refreshToken: 'local-refresh', createdAt: new Date().toISOString() }),
      { expirationTtl: 60 },
    );
    const seedCode = async (code: string, origin: string): Promise<void> => {
      await env.OAUTH_KV.put(
        `exchange:${createHash('sha256').update(code).digest('hex')}`,
        JSON.stringify({ sessionId, origin, createdAt: Date.now() }),
        { expirationTtl: 120 },
      );
    };
    const exchange = (code: string, origin: string): Promise<Response> =>
      worker.fetch(
        new Request('https://auth.example.com/session', {
          method: 'POST',
          headers: { Origin: origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        }),
        env,
      );

    const firstCode = 'local-exchange-code-1234567890abcdef';
    await seedCode(firstCode, 'http://localhost:5173');
    const wrongOrigin = await exchange(firstCode, 'http://127.0.0.1:5173');
    expect(wrongOrigin.status).toBe(401);
    const consumed = await exchange(firstCode, 'http://localhost:5173');
    expect(consumed.status).toBe(401);

    const secondCode = 'local-exchange-code-second-1234567890';
    await seedCode(secondCode, 'http://localhost:5173');
    const accepted = await exchange(secondCode, 'http://localhost:5173');
    expect(accepted.status).toBe(200);
    await expect(accepted.json()).resolves.toEqual({ session: sessionId });

    const replay = await exchange(secondCode, 'http://localhost:5173');
    expect(replay.status).toBe(401);
  });

  it('supports local development with an origin-bound session header when enabled', async () => {
    const env = { ...makeEnv(), ALLOW_LOCAL_DEV: 'true' };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const body = String(init.body ?? '');
      if (url === 'https://oauth2.googleapis.com/token' && body.includes('grant_type=authorization_code')) {
        return new Response(JSON.stringify({ refresh_token: 'local-refresh', access_token: 'a', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://oauth2.googleapis.com/token' && body.includes('grant_type=refresh_token')) {
        return new Response(JSON.stringify({ access_token: 'local-access', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === ABOUT_URL) {
        return jsonResponse({ user: { permissionId: 'local-user' } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const start = await worker.fetch(
      new Request('https://auth.example.com/auth/start?origin=http%3A%2F%2Flocalhost%3A5173'),
      env,
    );
    const state = new URL(start.headers.get('Location') ?? '').searchParams.get('state') ?? '';
    const stateCookie = setCookieValues(start).find((value) => value.startsWith('vsr_drive_state=')) ?? '';
    const callback = await worker.fetch(
      new Request(`https://auth.example.com/oauth/callback?code=local-code&state=${state}`, {
        headers: { Cookie: cookiePair(stateCookie) },
      }),
      env,
    );
    const location = new URL(callback.headers.get('Location') ?? '');
    expect(location.origin).toBe('http://localhost:5173');
    expect(location.pathname).toBe('/oauth-callback.html');
    expect(location.searchParams.get('status')).toBe('connected');
    expect(new URLSearchParams(location.hash.slice(1)).get('session')).toBeNull();
    const code = new URLSearchParams(location.hash.slice(1)).get('code') ?? '';
    expect(code).not.toBe('');

    const exchange = await worker.fetch(
      new Request('https://auth.example.com/session', {
        method: 'POST',
        headers: { Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      }),
      env,
    );
    expect(exchange.status).toBe(200);
    const session = ((await exchange.json()) as { session?: string }).session ?? '';
    expect(session).not.toBe('');

    const replay = await worker.fetch(
      new Request('https://auth.example.com/session', {
        method: 'POST',
        headers: { Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      }),
      env,
    );
    expect(replay.status).toBe(401);

    const status = await worker.fetch(
      new Request('https://auth.example.com/status', {
        headers: {
          'X-VSR-Session': session,
          'X-VSR-Device': DEVICE_A,
          Origin: 'http://localhost:5173',
        },
      }),
      env,
    );
    await expect(status.json()).resolves.toEqual({
      connected: true,
      accountId: accountKeyFor('local-user'),
      otherDevices: 0,
      otherActiveDevices: 0,
    });
    expect(status.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
    expect(status.headers.get('Access-Control-Allow-Headers')).toContain('X-VSR-Session');
    expect(status.headers.get('Access-Control-Allow-Headers')).toContain('X-VSR-Device');

    const token = await worker.fetch(
      new Request('https://auth.example.com/token', {
        headers: { 'X-VSR-Session': session, Origin: 'http://localhost:5173' },
      }),
      env,
    );
    expect(token.status).toBe(200);
    await expect(token.json()).resolves.toEqual({ access_token: 'local-access', expires_in: 3600 });

    const deniedStart = await worker.fetch(
      new Request('https://auth.example.com/auth/start?origin=http%3A%2F%2Flocalhost%3A5173'),
      env,
    );
    const deniedState = new URL(deniedStart.headers.get('Location') ?? '').searchParams.get('state') ?? '';
    const deniedCookie =
      setCookieValues(deniedStart).find((value) => value.startsWith('vsr_drive_state=')) ?? '';
    const deniedCallback = await worker.fetch(
      new Request(
        `https://auth.example.com/oauth/callback?error=access_denied&state=${deniedState}`,
        { headers: { Cookie: cookiePair(deniedCookie) } },
      ),
      env,
    );
    expect(deniedCallback.status).toBe(302);
    expect(deniedCallback.headers.get('Location')).toBe(
      'http://localhost:5173/oauth-callback.html?status=error&detail=access_denied',
    );
    expect(await env.OAUTH_KV.get(`state:${deniedState}`)).toBeNull();
  });

  it('exchanges a handoff code through the same-origin app API and sets an app cookie', async () => {
    const env = makeEnv();
    const sessionId = 'app-route-session-1234567890';
    await env.OAUTH_KV.put(
      `session:${createHash('sha256').update(sessionId).digest('hex')}`,
      JSON.stringify({ refreshToken: 'app-refresh', createdAt: new Date().toISOString() }),
      { expirationTtl: 60 },
    );
    const code = 'app-route-code-1234567890abcdef';
    await env.OAUTH_KV.put(
      `exchange:${createHash('sha256').update(code).digest('hex')}`,
      JSON.stringify({ sessionId, origin: 'https://app.example.com', createdAt: Date.now() }),
      { expirationTtl: 120 },
    );

    const exchange = await worker.fetch(
      new Request('https://app.example.com/auth-api/session', {
        method: 'POST',
        headers: {
          Origin: 'https://app.example.com',
          'Content-Type': 'application/json',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({ code }),
      }),
      env,
    );
    expect(exchange.status).toBe(200);
    await expect(exchange.json()).resolves.toEqual({ ok: true });
    const sessionCookie = setCookieValues(exchange).find((value) =>
      value.startsWith('vsr_drive_session='),
    );
    expect(sessionCookie).toBeTruthy();
    expect(sessionCookie).toMatch(/HttpOnly/i);
    expect(sessionCookie).toMatch(/Secure/i);
    expect(sessionCookie).toMatch(/SameSite=Lax/i);
    expect(sessionCookie).not.toMatch(/Domain=/i);

    const replay = await worker.fetch(
      new Request('https://app.example.com/auth-api/session', {
        method: 'POST',
        headers: {
          Origin: 'https://app.example.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ code }),
      }),
      env,
    );
    expect(replay.status).toBe(401);

    const status = await worker.fetch(
      new Request('https://app.example.com/auth-api/status', {
        headers: { Cookie: cookiePair(sessionCookie ?? ''), 'Sec-Fetch-Site': 'same-origin' },
      }),
      env,
    );
    expect(status.status).toBe(200);
    await expect(status.json()).resolves.toMatchObject({ connected: true });

    const evil = await worker.fetch(
      new Request('https://app.example.com/auth-api/status', {
        headers: { Cookie: cookiePair(sessionCookie ?? ''), Origin: 'https://evil.example' },
      }),
      env,
    );
    expect(evil.status).toBe(403);
  });

  it('hands off a legacy auth-domain cookie to the same-origin app API', async () => {
    const env = makeEnv();
    const sessionId = 'legacy-cookie-session-1234567890';
    await env.OAUTH_KV.put(
      `session:${createHash('sha256').update(sessionId).digest('hex')}`,
      JSON.stringify({ refreshToken: 'legacy-refresh', createdAt: new Date().toISOString() }),
      { expirationTtl: 60 },
    );
    const handoff = await worker.fetch(
      new Request('https://auth.example.com/session/handoff', {
        method: 'POST',
        headers: {
          Origin: 'https://app.example.com',
          Cookie: `vsr_drive_session=${sessionId}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      }),
      env,
    );
    expect(handoff.status).toBe(200);
    const { code } = (await handoff.json()) as { code?: string };
    expect(typeof code).toBe('string');
    expect(code).not.toBe(sessionId);

    const exchange = await worker.fetch(
      new Request('https://app.example.com/auth-api/session', {
        method: 'POST',
        headers: { Origin: 'https://app.example.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      }),
      env,
    );
    expect(exchange.status).toBe(200);
    await expect(exchange.json()).resolves.toEqual({ ok: true });
    const cookie = setCookieValues(exchange).find((value) =>
      value.startsWith('vsr_drive_session='),
    );
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it('returns to the connect page directly when redirect mode is requested', async () => {
    const env = makeEnv();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({ refresh_token: 'redirect-refresh', access_token: 'a', expires_in: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === ABOUT_URL) {
        return jsonResponse({ user: { permissionId: 'redirect-user' } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const start = await worker.fetch(
      new Request('https://auth.example.com/auth/start?mode=redirect'),
      env,
    );
    const state = new URL(start.headers.get('Location') ?? '').searchParams.get('state') ?? '';
    const stateCookie =
      setCookieValues(start).find((value) => value.startsWith('vsr_drive_state=')) ?? '';
    const callback = await worker.fetch(
      new Request(`https://auth.example.com/oauth/callback?code=abc&state=${state}`, {
        headers: { Cookie: cookiePair(stateCookie) },
      }),
      env,
    );
    expect(callback.status).toBe(302);
    const bridge = new URL(callback.headers.get('Location') ?? '');
    expect(bridge.origin).toBe('https://app.example.com');
    expect(bridge.pathname).toBe('/auth-api/session');
    const bridgeCode = bridge.searchParams.get('code') ?? '';
    expect(bridgeCode).toBeTruthy();

    const sessionCookie = setCookieValues(callback).find((value) =>
      value.startsWith('vsr_drive_session='),
    );
    expect(sessionCookie).toBeTruthy();
    const cookie = cookiePair(sessionCookie ?? '');

    const exchange = await worker.fetch(
      new Request(`https://app.example.com/auth-api/session?code=${encodeURIComponent(bridgeCode)}`),
      env,
    );
    expect(exchange.status).toBe(302);
    const location = new URL(exchange.headers.get('Location') ?? '');
    expect(location.origin).toBe('https://app.example.com');
    expect(location.pathname).toBe('/connect.html');
    expect(location.searchParams.get('auth')).toBe('connected');
    expect(location.searchParams.get('v')).toBe('2');
    expect(location.hash).toBe('');
    const appCookie = setCookieValues(exchange).find((value) =>
      value.startsWith('vsr_drive_session='),
    );
    expect(appCookie).toBeTruthy();
    expect(appCookie).toMatch(/HttpOnly/i);
    expect(appCookie).not.toMatch(/;\s*Domain=/i);

    const status = await worker.fetch(
      new Request('https://auth.example.com/status', {
        headers: {
          Cookie: cookie,
          'X-VSR-Device': DEVICE_A,
          Origin: 'https://app.example.com',
        },
      }),
      env,
    );
    await expect(status.json()).resolves.toEqual({
      connected: true,
      accountId: accountKeyFor('redirect-user'),
      otherDevices: 0,
      otherActiveDevices: 0,
    });
    expect(status.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example.com');
    expect(status.headers.get('Access-Control-Allow-Headers')).toContain('X-VSR-Session');
    expect(status.headers.get('Access-Control-Allow-Headers')).toContain('X-VSR-Device');

    const headerOnly = await worker.fetch(
      new Request('https://auth.example.com/status', {
        headers: {
          'X-VSR-Session': cookie.split('=')[1] ?? '',
          Origin: 'https://app.example.com',
        },
      }),
      env,
    );
    await expect(headerOnly.json()).resolves.toEqual({ connected: false });

    const token = await worker.fetch(
      new Request('https://auth.example.com/token', {
        headers: {
          Cookie: cookie,
          Origin: 'https://app.example.com',
        },
      }),
      env,
    );
    expect(token.status).toBe(200);
    await expect(token.json()).resolves.toEqual({ access_token: 'a', expires_in: 3600 });

    const deniedStart = await worker.fetch(
      new Request('https://auth.example.com/auth/start?mode=redirect'),
      env,
    );
    const deniedState = new URL(deniedStart.headers.get('Location') ?? '').searchParams.get('state') ?? '';
    const deniedCookie =
      setCookieValues(deniedStart).find((value) => value.startsWith('vsr_drive_state=')) ?? '';
    const deniedCallback = await worker.fetch(
      new Request(
        `https://auth.example.com/oauth/callback?error=access_denied&state=${deniedState}`,
        { headers: { Cookie: cookiePair(deniedCookie) } },
      ),
      env,
    );
    expect(deniedCallback.headers.get('Location')).toBe(
      'https://app.example.com/connect.html?auth=error&detail=access_denied',
    );
  });

  it('rejects callbacks with an invalid state and reports not connected without a session', async () => {
    const env = makeEnv();
    const callback = await worker.fetch(
      new Request('https://auth.example.com/oauth/callback?code=abc&state=wrong', {
        headers: { Cookie: 'vsr_drive_state=wrong-cookie' },
      }),
      env,
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get('Location')).toBe(
      'https://app.example.com/oauth-callback.html?status=error&detail=invalid_state',
    );

    const token = await worker.fetch(
      new Request('https://auth.example.com/token', {
        headers: { Origin: 'https://app.example.com' },
      }),
      env,
    );
    expect(token.status).toBe(401);
    await expect(token.json()).resolves.toEqual({ error: 'not_connected' });

    const disallowedPreflight = await worker.fetch(
      new Request('https://auth.example.com/token', {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      }),
      env,
    );
    expect(disallowedPreflight.status).toBe(204);
    expect(disallowedPreflight.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('recognises sessions on the same Google account and counts other devices', async () => {
    const env = makeEnv();
    const permissionByCode: Record<string, string> = {
      a: 'shared-user',
      b: 'shared-user',
      c: 'other-user',
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const body = String(init.body ?? '');
      if (url === 'https://oauth2.googleapis.com/token') {
        const code = new URLSearchParams(body).get('code') ?? '';
        return jsonResponse({
          refresh_token: `refresh-${code}`,
          access_token: `access-${code}`,
          expires_in: 3600,
        });
      }
      if (url === ABOUT_URL) {
        const authorization = new Headers(init.headers).get('Authorization') ?? '';
        const code = authorization.replace(/^Bearer access-/, '');
        return jsonResponse({ user: { permissionId: permissionByCode[code] } });
      }
      if (url === 'https://oauth2.googleapis.com/revoke') {
        return new Response('', { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const a = await connectViaPopup(env, 'a');
    const b = await connectViaPopup(env, 'b');
    const c = await connectViaPopup(env, 'c');
    expect(a.response.status).toBe(302);
    expect(b.response.status).toBe(302);
    expect(c.response.status).toBe(302);

    const statusFor = async (cookie: string, deviceId: string): Promise<unknown> => {
      const response = await worker.fetch(
        new Request('https://auth.example.com/status', {
          headers: {
            Cookie: cookie,
            'X-VSR-Device': deviceId,
            Origin: 'https://app.example.com',
          },
        }),
        env,
      );
      return response.json();
    };

    await expect(statusFor(a.cookie, DEVICE_A)).resolves.toEqual({
      connected: true,
      accountId: accountKeyFor('shared-user'),
      otherDevices: 0,
      otherActiveDevices: 0,
    });
    await expect(statusFor(b.cookie, DEVICE_B)).resolves.toEqual({
      connected: true,
      accountId: accountKeyFor('shared-user'),
      otherDevices: 1,
      otherActiveDevices: 1,
    });
    await expect(statusFor(a.cookie, DEVICE_A)).resolves.toEqual({
      connected: true,
      accountId: accountKeyFor('shared-user'),
      otherDevices: 1,
      otherActiveDevices: 1,
    });
    await expect(statusFor(c.cookie, DEVICE_C)).resolves.toEqual({
      connected: true,
      accountId: accountKeyFor('other-user'),
      otherDevices: 0,
      otherActiveDevices: 0,
    });

    const acquire = await postLease(env, a.cookie, DEVICE_A, 'acquire');
    await expect(acquire.json()).resolves.toMatchObject({ supported: true, active: true, locked: false });

    const disconnect = await worker.fetch(
      new Request('https://auth.example.com/disconnect', {
        method: 'POST',
        headers: {
          Cookie: a.cookie,
          'X-VSR-Device': DEVICE_A,
          Origin: 'https://app.example.com',
        },
      }),
      env,
    );
    expect(disconnect.status).toBe(200);
    await expect(statusFor(b.cookie, DEVICE_B)).resolves.toEqual({
      connected: true,
      accountId: accountKeyFor('shared-user'),
      otherDevices: 0,
      otherActiveDevices: 0,
    });
    const stillConnectedToken = await worker.fetch(
      new Request('https://auth.example.com/token', {
        headers: { Cookie: b.cookie, Origin: 'https://app.example.com' },
      }),
      env,
    );
    expect(stillConnectedToken.status).toBe(200);
    const acquireByB = await postLease(env, b.cookie, DEVICE_B, 'acquire');
    await expect(acquireByB.json()).resolves.toMatchObject({
      supported: true,
      active: true,
      locked: false,
    });
    expect([...env.OAUTH_KV.store.keys()].filter((key) => key.startsWith('session:'))).toHaveLength(2);
    expect([...env.OAUTH_KV.store.keys()].filter((key) => key.startsWith('account:'))).toHaveLength(0);
  });

  it('backfills account identity on token refresh for existing sessions', async () => {
    const env = makeEnv();
    const legacySessionId = 'legacy-session-token-1234567890';
    const legacyHash = createHash('sha256').update(legacySessionId).digest('hex');
    await env.OAUTH_KV.put(
      `session:${legacyHash}`,
      JSON.stringify({ refreshToken: 'legacy-refresh', createdAt: '2026-12-01T00:00:00.000Z' }),
      { expirationTtl: 60 * 60 * 24 * 365 },
    );
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        expect(String(init.body)).toContain('refresh_token=legacy-refresh');
        return jsonResponse({ access_token: 'legacy-access', expires_in: 3600 });
      }
      if (url === ABOUT_URL) {
        expect(new Headers(init.headers).get('Authorization')).toBe('Bearer legacy-access');
        return jsonResponse({ user: { permissionId: 'legacy-user' } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const token = await worker.fetch(
      new Request('https://auth.example.com/token', {
        headers: {
          Cookie: `vsr_drive_session=${legacySessionId}`,
          Origin: 'https://app.example.com',
        },
      }),
      env,
    );
    expect(token.status).toBe(200);
    await expect(token.json()).resolves.toEqual({ access_token: 'legacy-access', expires_in: 3600 });
    const updated = (await env.OAUTH_KV.get(`session:${legacyHash}`, 'json')) as {
      accountKey?: string;
    };
    expect(updated.accountKey).toBe(accountKeyFor('legacy-user'));
    expect([...env.OAUTH_KV.store.keys()].filter((key) => key.startsWith('account:'))).toHaveLength(0);

    const status = await worker.fetch(
      new Request('https://auth.example.com/status', {
        headers: {
          Cookie: `vsr_drive_session=${legacySessionId}`,
          'X-VSR-Device': DEVICE_A,
          Origin: 'https://app.example.com',
        },
      }),
      env,
    );
    await expect(status.json()).resolves.toEqual({
      connected: true,
      accountId: accountKeyFor('legacy-user'),
      otherDevices: 0,
      otherActiveDevices: 0,
    });
  });

  it('keeps sign-in working when the Google account lookup fails', async () => {
    const env = makeEnv();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const body = String(init.body ?? '');
      if (url === 'https://oauth2.googleapis.com/token') {
        return jsonResponse({
          refresh_token: 'fallback-refresh',
          access_token: 'fallback-access',
          expires_in: 3600,
        });
      }
      if (url === ABOUT_URL) {
        return jsonResponse({ error: 'unavailable' }, 503);
      }
      throw new Error(`Unexpected fetch: ${url} ${body}`);
    });

    const { response, cookie } = await connectViaPopup(env, 'fallback');
    expect(response.status).toBe(302);
    const fallbackLocation = new URL(response.headers.get('Location') ?? '');
    expect(fallbackLocation.pathname).toBe('/auth-api/session');
    expect(fallbackLocation.searchParams.get('code')).toBeTruthy();

    const status = await worker.fetch(
      new Request('https://auth.example.com/status', {
        headers: {
          Cookie: cookie,
          'X-VSR-Device': DEVICE_A,
          Origin: 'https://app.example.com',
        },
      }),
      env,
    );
    await expect(status.json()).resolves.toEqual({
      connected: true,
      accountId: null,
      otherDevices: 0,
      otherActiveDevices: 0,
    });

    const lease = await postLease(env, cookie, DEVICE_A, 'acquire');
    await expect(lease.json()).resolves.toEqual({
      supported: false,
      active: false,
      locked: false,
    });
  });

  it('locks a second device and supports takeover, release and lease expiry', async () => {
    const env = makeEnv();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const body = String(init.body ?? '');
      if (url === 'https://oauth2.googleapis.com/token') {
        const code = new URLSearchParams(body).get('code') ?? '';
        return jsonResponse({
          refresh_token: `refresh-${code}`,
          access_token: `access-${code}`,
          expires_in: 3600,
        });
      }
      if (url === ABOUT_URL) {
        const authorization = new Headers(init.headers).get('Authorization') ?? '';
        const code = authorization.replace(/^Bearer access-/, '');
        return jsonResponse({
          user: { permissionId: code === 'c' ? 'other-user' : 'shared-user' },
        });
      }
      if (url === 'https://oauth2.googleapis.com/revoke') {
        return new Response('', { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const a = await connectViaPopup(env, 'a');
    const b = await connectViaPopup(env, 'b');
    const c = await connectViaPopup(env, 'c');

    const first = await postLease(env, a.cookie, DEVICE_A, 'acquire');
    const firstBody = (await first.json()) as {
      supported: boolean;
      active: boolean;
      locked: boolean;
      expiresAt: number;
    };
    expect(first.status).toBe(200);
    expect(firstBody).toMatchObject({ supported: true, active: true, locked: false });
    expect(typeof firstBody.expiresAt).toBe('number');

    const blocked = await postLease(env, b.cookie, DEVICE_B, 'acquire');
    const blockedBody = (await blocked.json()) as { active: boolean; locked: boolean; expiresAt: number };
    expect(blockedBody).toMatchObject({ supported: true, active: false, locked: true });
    expect(blockedBody.expiresAt).toBe(firstBody.expiresAt);

    const renew = await postLease(env, a.cookie, DEVICE_A, 'acquire');
    await expect(renew.json()).resolves.toMatchObject({ active: true, locked: false });

    const takeover = await postLease(env, b.cookie, DEVICE_B, 'takeover');
    const takeoverBody = (await takeover.json()) as { active: boolean; locked: boolean; expiresAt: number };
    expect(takeoverBody).toMatchObject({ supported: true, active: true, locked: false });
    expect(takeoverBody.expiresAt).toBeGreaterThanOrEqual(firstBody.expiresAt);

    const oldDevice = await postLease(env, a.cookie, DEVICE_A, 'acquire');
    await expect(oldDevice.json()).resolves.toMatchObject({ active: false, locked: true });

    const staleRelease = await postLease(env, a.cookie, DEVICE_A, 'release');
    await expect(staleRelease.json()).resolves.toMatchObject({ released: false });
    const holderStillActive = await postLease(env, b.cookie, DEVICE_B, 'acquire');
    await expect(holderStillActive.json()).resolves.toMatchObject({ active: true, locked: false });

    const release = await postLease(env, b.cookie, DEVICE_B, 'release');
    await expect(release.json()).resolves.toMatchObject({ released: true, active: false });
    const afterRelease = await postLease(env, a.cookie, DEVICE_A, 'acquire');
    await expect(afterRelease.json()).resolves.toMatchObject({ active: true, locked: false });

    const otherAccount = await postLease(env, c.cookie, DEVICE_C, 'acquire');
    await expect(otherAccount.json()).resolves.toMatchObject({ active: true, locked: false });

    const nowSpy = vi.spyOn(Date, 'now');
    const base = 2_000_000_000_000;
    nowSpy.mockReturnValue(base);
    await postLease(env, a.cookie, DEVICE_A, 'acquire');
    nowSpy.mockReturnValue(base + 90_001);
    const expired = await postLease(env, b.cookie, DEVICE_B, 'acquire');
    await expect(expired.json()).resolves.toMatchObject({ active: true, locked: false });
  });

  it('pushes lease changes over WebSockets and releases after close grace, expiry and logout', async () => {
    const nowSpy = vi.spyOn(Date, 'now');
    const base = 3_000_000_000_000;
    nowSpy.mockReturnValue(base);
    const ctx = new FakeSocketContext();
    const coordinator = new AccountCoordinator(ctx, {});
    const wsA = new FakeWebSocket();
    wsA.serializeAttachment({ deviceId: DEVICE_A, sessionHash: 'hash-a' });
    ctx.acceptWebSocket(wsA);
    const wsB = new FakeWebSocket();
    wsB.serializeAttachment({ deviceId: DEVICE_B, sessionHash: 'hash-b' });
    ctx.acceptWebSocket(wsB);

    await coordinator.webSocketMessage(wsA, JSON.stringify({ action: 'acquire', requestId: 'r1' }));
    expect(sentMessages(wsA).at(-1)).toEqual({
      type: 'lease',
      active: true,
      locked: false,
      expiresAt: base + 90_000,
      requestId: 'r1',
    });

    await coordinator.webSocketMessage(wsB, JSON.stringify({ action: 'acquire', requestId: 'r2' }));
    expect(sentMessages(wsB).at(-1)).toMatchObject({ active: false, locked: true, requestId: 'r2' });
    expect(wsA.sent).toHaveLength(1);

    await coordinator.webSocketMessage(wsA, JSON.stringify({ action: 'acquire', requestId: 'r3' }));
    expect(sentMessages(wsA).at(-1)).toMatchObject({ active: true, locked: false, requestId: 'r3' });
    // A's initial acquisition notified B it was locked; renewing the same lease must not send more traffic.
    expect(wsB.sent).toHaveLength(2);

    await coordinator.webSocketMessage(wsB, JSON.stringify({ action: 'takeover', requestId: 'r4' }));
    expect(sentMessages(wsB).at(-1)).toMatchObject({ active: true, locked: false, requestId: 'r4' });
    expect(sentMessages(wsA).at(-1)).toMatchObject({ active: false, locked: true });

    await coordinator.webSocketMessage(wsA, JSON.stringify({ action: 'acquire', requestId: 'r5' }));
    expect(sentMessages(wsA).at(-1)).toMatchObject({
      active: false,
      locked: true,
      requestId: 'r5',
    });

    await coordinator.webSocketMessage(wsB, JSON.stringify({ action: 'release', requestId: 'r6' }));
    expect(sentMessages(wsB).at(-1)).toMatchObject({ released: true, requestId: 'r6' });
    expect(sentMessages(wsA).at(-1)).toMatchObject({ released: true, active: false, locked: false });

    await coordinator.webSocketMessage(wsA, JSON.stringify({ action: 'acquire', requestId: 'r7' }));
    expect(sentMessages(wsA).at(-1)).toMatchObject({ active: true, locked: false, requestId: 'r7' });

    // Closing the active socket gives a short grace period before expiry releases the lease.
    await coordinator.webSocketClose(wsA);
    expect(ctx.storage.alarmAt).toBe(base + 3_000);
    nowSpy.mockReturnValue(base + 3_001);
    const wsBCount = wsB.sent.length;
    await coordinator.alarm();
    expect(wsB.sent.length).toBeGreaterThan(wsBCount);
    expect(sentMessages(wsB).at(-1)).toMatchObject({ released: true, active: false, locked: false });

    // A new holder can be removed on logout, releasing the lease and closing its socket.
    await coordinator.webSocketMessage(wsB, JSON.stringify({ action: 'acquire', requestId: 'r8' }));
    await coordinator.removeSession({ sessionHash: 'hash-b' });
    expect(wsB.closed).toBe(true);
    expect(sentMessages(wsA).at(-1)).toMatchObject({ released: true, active: false, locked: false });
  });

  it('exposes the authenticated WebSocket lease route and rejects invalid upgrades', async () => {
    const env = makeEnv();
    const sessionId = 'lease-socket-session-1234567890';
    const sessionHash = createHash('sha256').update(sessionId).digest('hex');
    await env.OAUTH_KV.put(
      `session:${sessionHash}`,
      JSON.stringify({
        refreshToken: 'fake-refresh',
        createdAt: new Date().toISOString(),
        accountKey: accountKeyFor('socket-user'),
      }),
      { expirationTtl: 3600 },
    );
    const forwarded: Request[] = [];
    (env as unknown as { ACCOUNT_COORDINATOR: unknown }).ACCOUNT_COORDINATOR = {
      getByName: () => ({
        fetch: async (request: Request) => {
          forwarded.push(request);
          return new Response('upgraded', { status: 200 });
        },
      }),
    };

    const noOrigin = await worker.fetch(
      new Request(`https://auth.example.com/lease/socket?device=${DEVICE_A}`),
      env,
    );
    expect(noOrigin.status).toBe(403);

    const noUpgrade = await worker.fetch(
      new Request(`https://auth.example.com/lease/socket?device=${DEVICE_A}`, {
        headers: { Origin: 'https://app.example.com' },
      }),
      env,
    );
    expect(noUpgrade.status).toBe(426);

    const noSession = await worker.fetch(
      new Request(`https://auth.example.com/lease/socket?device=${DEVICE_A}`, {
        headers: {
          Origin: 'https://app.example.com',
          Upgrade: 'websocket',
          Connection: 'Upgrade',
          'Sec-WebSocket-Protocol': `vsr-session, ${sessionId}`,
        },
      }),
      env,
    );
    expect(noSession.status).toBe(401);

    const cookie = `vsr_drive_session=${sessionId}`;
    const missingDevice = await worker.fetch(
      new Request('https://auth.example.com/lease/socket', {
        headers: {
          Cookie: cookie,
          Origin: 'https://app.example.com',
          Upgrade: 'websocket',
          Connection: 'Upgrade',
        },
      }),
      env,
    );
    expect(missingDevice.status).toBe(400);

    const upgraded = await worker.fetch(
      new Request(`https://auth.example.com/lease/socket?device=${DEVICE_A}`, {
        headers: {
          Cookie: cookie,
          Origin: 'https://app.example.com',
          Upgrade: 'websocket',
          Connection: 'Upgrade',
        },
      }),
      env,
    );
    expect(upgraded.status).toBe(200);
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0].headers.get('Upgrade')).toBe('websocket');
    expect(forwarded[0].headers.get('X-VSR-Device')).toBe(DEVICE_A);
    expect(forwarded[0].headers.get('X-VSR-Session-Hash')).toBe(sessionHash);
  });

  it('requires a valid device id, action and allowed origin for lease requests', async () => {
    const env = makeEnv();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const body = String(init.body ?? '');
      if (url === 'https://oauth2.googleapis.com/token') {
        return jsonResponse({
          refresh_token: 'refresh',
          access_token: 'access',
          expires_in: 3600,
        });
      }
      if (url === ABOUT_URL) return jsonResponse({ user: { permissionId: 'user-1' } });
      throw new Error(`Unexpected fetch: ${url} ${body}`);
    });
    const connected = await connectViaPopup(env, 'lease');
    const cookie = connected.cookie;

    const shortDevice = await worker.fetch(
      new Request('https://auth.example.com/lease', {
        method: 'POST',
        headers: {
          Cookie: cookie,
          'X-VSR-Device': 'short',
          Origin: 'https://app.example.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'acquire' }),
      }),
      env,
    );
    expect(shortDevice.status).toBe(400);
    await expect(shortDevice.json()).resolves.toEqual({ error: 'invalid_device' });

    const badAction = await worker.fetch(
      new Request('https://auth.example.com/lease', {
        method: 'POST',
        headers: {
          Cookie: cookie,
          'X-VSR-Device': DEVICE_A,
          Origin: 'https://app.example.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'steal' }),
      }),
      env,
    );
    expect(badAction.status).toBe(400);
    await expect(badAction.json()).resolves.toEqual({ error: 'invalid_action' });

    const badOrigin = await worker.fetch(
      new Request('https://auth.example.com/lease', {
        method: 'POST',
        headers: {
          Cookie: cookie,
          'X-VSR-Device': DEVICE_A,
          Origin: 'https://evil.example',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'acquire' }),
      }),
      env,
    );
    expect(badOrigin.status).toBe(403);

    const noSession = await worker.fetch(
      new Request('https://auth.example.com/lease', {
        method: 'POST',
        headers: {
          'X-VSR-Device': DEVICE_A,
          Origin: 'https://app.example.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'acquire' }),
      }),
      env,
    );
    expect(noSession.status).toBe(401);
    await expect(noSession.json()).resolves.toEqual({ error: 'not_connected' });
  });
});
