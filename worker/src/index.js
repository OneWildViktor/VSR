import { DurableObject } from 'cloudflare:workers';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_DRIVE_ABOUT_URL = 'https://www.googleapis.com/drive/v3/about?fields=user(permissionId)';
const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const SESSION_COOKIE = 'vsr_drive_session';
const AUTH_API_PREFIX = '/auth-api';
const STATE_COOKIE = 'vsr_drive_state';
const SESSION_MAX_AGE = 60 * 60 * 24 * 365;
const STATE_MAX_AGE = 600;
const LEASE_TTL_MS = 90_000;
const SOCKET_CLOSE_GRACE_MS = 3_000;
const DEVICE_ACTIVE_MS = 30 * 60 * 1000;
const DEVICE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{16,80}$/;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function base64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function parseCookies(request) {
  const header = request.headers.get('Cookie') || '';
  const cookies = {};
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

function cookieAttributes(_request, _env, maxAge) {
  // Host-only cookie for the Worker: never shared with sibling subdomains.
  return `Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function buildCookie(request, env, name, value, maxAge) {
  return `${name}=${encodeURIComponent(value)}; ${cookieAttributes(request, env, maxAge)}`;
}

function isLocalDevOrigin(value) {
  try {
    const url = new URL(value);
    const host = url.hostname;
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local')
    );
  } catch {
    return false;
  }
}

function allowLocalDev(env) {
  // Local development origins must be explicitly enabled; fail closed by default.
  return String(env.ALLOW_LOCAL_DEV || '').toLowerCase() === 'true';
}

function appOrigin(env) {
  return String(env.APP_ORIGIN || '').trim().replace(/\/+$/, '');
}

function isAppRouteRequest(request, env) {
  try {
    const url = new URL(request.url);
    return (
      url.origin === appOrigin(env) &&
      (url.pathname === AUTH_API_PREFIX || url.pathname.startsWith(`${AUTH_API_PREFIX}/`))
    );
  } catch {
    return false;
  }
}

function isSameOriginAppRequest(request, env) {
  if (!isAppRouteRequest(request, env)) return false;
  const site = (request.headers.get('Sec-Fetch-Site') || '').toLowerCase();
  return !site || site === 'same-origin';
}

function allowedOrigins(env) {
  const localDev = allowLocalDev(env);
  const values = [env.APP_ORIGIN, ...(env.APP_ORIGINS || '').split(',')]
    .map((value) => (value || '').trim().replace(/\/$/, ''))
    .filter(Boolean)
    .filter((value) => {
      try {
        const url = new URL(value);
        if (isLocalDevOrigin(value)) return localDev;
        return url.protocol === 'https:';
      } catch {
        return false;
      }
    });
  return [...new Set(values)];
}

function isAllowedOrigin(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (origin) return allowedOrigins(env).includes(origin);
  return isSameOriginAppRequest(request, env);
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (!origin || !allowedOrigins(env).includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-VSR-Session, X-VSR-Device',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

function sessionIdsFromRequest(request, env) {
  const ids = [];
  const origin = request.headers.get('Origin') || '';
  // Production uses the host-only HttpOnly cookie. Header sessions are only
  // accepted from explicitly enabled local development origins.
  if (isAllowedOrigin(request, env) && isLocalDevOrigin(origin)) {
    const headerSession = request.headers.get('X-VSR-Session');
    if (headerSession && /^[A-Za-z0-9_-]{20,}$/.test(headerSession)) ids.push(headerSession);
  }
  const cookieSession = parseCookies(request)[SESSION_COOKIE];
  if (cookieSession && !ids.includes(cookieSession)) ids.push(cookieSession);
  return ids;
}

async function resolveSession(request, env) {
  for (const sessionId of sessionIdsFromRequest(request, env)) {
    const session = await readSession(env, sessionId);
    if (session) return { sessionId, session };
  }
  return null;
}

function websocketSessionIdFromRequest(request) {
  const header = request.headers.get('Sec-WebSocket-Protocol') || '';
  const tokens = header
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const marker = tokens.indexOf('vsr-session');
  if (marker === -1) return '';
  const sessionId = tokens[marker + 1] || '';
  return /^[A-Za-z0-9_-]{20,}$/.test(sessionId) ? sessionId : '';
}

async function resolveWebSocketSession(request, env) {
  const origin = request.headers.get('Origin') || '';
  const protocolSessionId = websocketSessionIdFromRequest(request);
  if (protocolSessionId && isAllowedOrigin(request, env) && isLocalDevOrigin(origin)) {
    const session = await readSession(env, protocolSessionId);
    if (session) return { sessionId: protocolSessionId, session };
  }
  return resolveSession(request, env);
}

function withCors(response, request, env) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(corsHeaders(request, env))) {
    headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function redirectToApp(request, env, status, detail = '', origin = env.APP_ORIGIN) {
  const target = new URL('/oauth-callback.html', origin);
  target.searchParams.set('status', status);
  if (detail) target.searchParams.set('detail', detail);
  return new Response(null, {
    status: 302,
    headers: {
      Location: target.toString(),
      'Cache-Control': 'no-store',
      'Set-Cookie': buildCookie(request, env, STATE_COOKIE, '', 0),
    },
  });
}

function redirectToConnect(request, env, origin, status, detail = '') {
  const target = new URL('/connect.html', origin);
  target.searchParams.set('auth', status);
  if (detail) target.searchParams.set('detail', detail);
  return new Response(null, {
    status: 302,
    headers: {
      Location: target.toString(),
      'Cache-Control': 'no-store',
      'Set-Cookie': buildCookie(request, env, STATE_COOKIE, '', 0),
    },
  });
}

function legacyAccountSessionKey(accountKey, sessionHash) {
  return `account:${accountKey}:session:${sessionHash}`;
}

function cleanDeviceId(value) {
  return typeof value === 'string' && DEVICE_ID_PATTERN.test(value) ? value : '';
}

function readDeviceId(request) {
  return cleanDeviceId(request.headers.get('X-VSR-Device') || '');
}

async function readSession(env, sessionId) {
  if (!sessionId) return null;
  const value = await env.OAUTH_KV.get(`session:${await sha256(sessionId)}`, 'json');
  return value && typeof value.refreshToken === 'string' ? value : null;
}

async function writeSession(env, sessionId, session) {
  await env.OAUTH_KV.put(`session:${await sha256(sessionId)}`, JSON.stringify(session), {
    expirationTtl: SESSION_MAX_AGE,
  });
}

async function deleteSession(env, sessionId, session = null) {
  if (!sessionId) return;
  const sessionHash = await sha256(sessionId);
  const existing = session ?? (await env.OAUTH_KV.get(`session:${sessionHash}`, 'json'));
  if (existing && typeof existing.accountKey === 'string' && existing.accountKey) {
    // Clean up presence markers written by the previous KV-based implementation.
    await env.OAUTH_KV.delete(legacyAccountSessionKey(existing.accountKey, sessionHash));
  }
  await env.OAUTH_KV.delete(`session:${sessionHash}`);
}

/**
 * Derive a stable, non-reversible account key from the Drive account behind an
 * access token. Uses the existing drive.file scope and only reads permissionId;
 * no profile, name or email address is requested.
 */
async function resolveAccountKey(accessToken) {
  if (typeof accessToken !== 'string' || !accessToken) return null;
  try {
    const response = await fetch(GOOGLE_DRIVE_ABOUT_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) {
      console.warn(`Google Drive account lookup failed (${response.status})`);
      return null;
    }
    const data = await response.json();
    const permissionId =
      data && data.user && typeof data.user.permissionId === 'string'
        ? data.user.permissionId
        : '';
    if (!permissionId) return null;
    return sha256(`vsr-drive-account:${permissionId}`);
  } catch (err) {
    console.warn('Google Drive account lookup failed', err);
    return null;
  }
}

function coordinatorFor(env, accountKey) {
  if (!accountKey || !env.ACCOUNT_COORDINATOR) return null;
  const namespace = env.ACCOUNT_COORDINATOR;
  if (typeof namespace.getByName === 'function') return namespace.getByName(accountKey);
  if (typeof namespace.idFromName === 'function' && typeof namespace.get === 'function') {
    return namespace.get(namespace.idFromName(accountKey));
  }
  return null;
}

async function forgetCoordinatorSession(env, sessionId, session) {
  if (!session || typeof session.accountKey !== 'string' || !session.accountKey) return;
  const coordinator = coordinatorFor(env, session.accountKey);
  if (!coordinator) return;
  try {
    await coordinator.removeSession({ sessionHash: await sha256(sessionId) });
  } catch (err) {
    console.warn('Account session cleanup failed', err);
  }
}

function emptyCoordinatorState() {
  return { devices: {}, lease: null };
}

function normalizeCoordinatorState(raw) {
  const state = emptyCoordinatorState();
  if (!raw || typeof raw !== 'object') return state;
  if (raw.devices && typeof raw.devices === 'object') {
    for (const [deviceId, device] of Object.entries(raw.devices)) {
      if (!cleanDeviceId(deviceId) || !device || typeof device !== 'object') continue;
      if (typeof device.sessionHash !== 'string' || typeof device.lastSeenAt !== 'number') continue;
      state.devices[deviceId] = {
        sessionHash: device.sessionHash,
        lastSeenAt: device.lastSeenAt,
        createdAt: typeof device.createdAt === 'number' ? device.createdAt : device.lastSeenAt,
      };
    }
  }
  if (
    raw.lease &&
    typeof raw.lease === 'object' &&
    cleanDeviceId(raw.lease.deviceId) &&
    typeof raw.lease.expiresAt === 'number'
  ) {
    state.lease = {
      deviceId: raw.lease.deviceId,
      sessionHash: typeof raw.lease.sessionHash === 'string' ? raw.lease.sessionHash : '',
      acquiredAt: typeof raw.lease.acquiredAt === 'number' ? raw.lease.acquiredAt : raw.lease.expiresAt,
      expiresAt: raw.lease.expiresAt,
    };
  }
  return state;
}

function pruneCoordinatorState(state, now) {
  for (const [deviceId, device] of Object.entries(state.devices)) {
    if (device.lastSeenAt <= now - DEVICE_RETENTION_MS) delete state.devices[deviceId];
  }
  if (state.lease && state.lease.expiresAt <= now) state.lease = null;
}

function registerCoordinatorDevice(state, deviceId, sessionHash, now) {
  const existing = state.devices[deviceId];
  state.devices[deviceId] = {
    sessionHash,
    lastSeenAt: now,
    createdAt: existing ? existing.createdAt : now,
  };
}

/**
 * One Durable Object per hashed Google account. Serialises presence and the
 * single-active-device lease for that account.
 */
export class AccountCoordinator extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
  }

  async loadState() {
    return normalizeCoordinatorState(await this.ctx.storage.get('state'));
  }

  async saveState(state) {
    await this.ctx.storage.put('state', state);
  }

  async scheduleLeaseAlarm(expiresAt) {
    if (typeof this.ctx.storage.setAlarm === 'function') {
      await this.ctx.storage.setAlarm(expiresAt);
    }
  }

  async clearLeaseAlarm() {
    if (typeof this.ctx.storage.deleteAlarm === 'function') {
      await this.ctx.storage.deleteAlarm();
    }
  }

  socketAttachment(ws) {
    try {
      const attachment = ws.deserializeAttachment && ws.deserializeAttachment();
      return attachment && typeof attachment === 'object' ? attachment : {};
    } catch {
      return {};
    }
  }

  sendSocket(ws, payload) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      /* socket closed */
    }
  }

  broadcastSockets(payload) {
    if (typeof this.ctx.getWebSockets !== 'function') return;
    const message = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(message);
      } catch {
        /* ignore closed sockets */
      }
    }
  }

  broadcastToOtherDevices(deviceId, payload) {
    if (typeof this.ctx.getWebSockets !== 'function') return;
    const message = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = this.socketAttachment(ws);
      if (cleanDeviceId(attachment.deviceId) === deviceId) continue;
      try {
        ws.send(message);
      } catch {
        /* ignore closed sockets */
      }
    }
  }

  async status(input) {
    const deviceId = cleanDeviceId(input && input.deviceId);
    const sessionHash = input && typeof input.sessionHash === 'string' ? input.sessionHash : '';
    if (!deviceId || !sessionHash) return { otherDevices: 0, otherActiveDevices: 0 };
    const now = Date.now();
    const state = await this.loadState();
    pruneCoordinatorState(state, now);
    registerCoordinatorDevice(state, deviceId, sessionHash, now);
    await this.saveState(state);
    let otherDevices = 0;
    let otherActiveDevices = 0;
    for (const [id, device] of Object.entries(state.devices)) {
      if (id === deviceId) continue;
      otherDevices += 1;
      if (device.lastSeenAt > now - DEVICE_ACTIVE_MS) otherActiveDevices += 1;
    }
    return { otherDevices, otherActiveDevices };
  }

  async acquireLease(input) {
    const deviceId = cleanDeviceId(input && input.deviceId);
    const sessionHash = input && typeof input.sessionHash === 'string' ? input.sessionHash : '';
    if (!deviceId) return { active: false, locked: false, expiresAt: null };
    const now = Date.now();
    const state = await this.loadState();
    pruneCoordinatorState(state, now);
    registerCoordinatorDevice(state, deviceId, sessionHash, now);
    if (state.lease && state.lease.deviceId !== deviceId) {
      await this.saveState(state);
      return { active: false, locked: true, expiresAt: state.lease.expiresAt };
    }
    let changed = false;
    if (state.lease && state.lease.deviceId === deviceId) {
      state.lease.expiresAt = now + LEASE_TTL_MS;
      if (sessionHash) state.lease.sessionHash = sessionHash;
    } else {
      state.lease = {
        deviceId,
        sessionHash,
        acquiredAt: now,
        expiresAt: now + LEASE_TTL_MS,
      };
      changed = true;
    }
    await this.saveState(state);
    await this.scheduleLeaseAlarm(state.lease.expiresAt);
    if (changed) {
      this.broadcastToOtherDevices(deviceId, {
        type: 'lease',
        active: false,
        locked: true,
        expiresAt: state.lease.expiresAt,
      });
    }
    return { active: true, locked: false, expiresAt: state.lease.expiresAt };
  }

  async takeOverLease(input) {
    const deviceId = cleanDeviceId(input && input.deviceId);
    const sessionHash = input && typeof input.sessionHash === 'string' ? input.sessionHash : '';
    if (!deviceId) return { active: false, locked: false, expiresAt: null };
    const now = Date.now();
    const state = await this.loadState();
    pruneCoordinatorState(state, now);
    registerCoordinatorDevice(state, deviceId, sessionHash, now);
    const previousDeviceId = state.lease ? state.lease.deviceId : null;
    state.lease = {
      deviceId,
      sessionHash,
      acquiredAt: now,
      expiresAt: now + LEASE_TTL_MS,
    };
    await this.saveState(state);
    await this.scheduleLeaseAlarm(state.lease.expiresAt);
    if (previousDeviceId !== deviceId) {
      this.broadcastToOtherDevices(deviceId, {
        type: 'lease',
        active: false,
        locked: true,
        expiresAt: state.lease.expiresAt,
      });
    }
    return { active: true, locked: false, expiresAt: state.lease.expiresAt };
  }

  async releaseLease(input) {
    const deviceId = cleanDeviceId(input && input.deviceId);
    if (!deviceId) return { released: false };
    const now = Date.now();
    const state = await this.loadState();
    pruneCoordinatorState(state, now);
    let released = false;
    if (state.lease && state.lease.deviceId === deviceId) {
      state.lease = null;
      released = true;
    }
    if (released) {
      await this.saveState(state);
      await this.clearLeaseAlarm();
      this.broadcastToOtherDevices(deviceId, {
        type: 'lease',
        released: true,
        active: false,
        locked: false,
      });
    }
    return { released };
  }

  async removeSession(input) {
    const sessionHash = input && typeof input.sessionHash === 'string' ? input.sessionHash : '';
    if (!sessionHash) return { removed: 0, released: false };
    const state = await this.loadState();
    let removed = 0;
    for (const [deviceId, device] of Object.entries(state.devices)) {
      if (device.sessionHash === sessionHash) {
        delete state.devices[deviceId];
        removed += 1;
      }
    }
    let released = false;
    if (state.lease && state.lease.sessionHash === sessionHash) {
      state.lease = null;
      released = true;
      await this.clearLeaseAlarm();
    }
    if (removed > 0 || released) await this.saveState(state);
    if (released) {
      this.broadcastSockets({ type: 'lease', released: true, active: false, locked: false });
    }
    if (typeof this.ctx.getWebSockets === 'function') {
      for (const ws of this.ctx.getWebSockets()) {
        const attachment = this.socketAttachment(ws);
        if (attachment.sessionHash !== sessionHash) continue;
        try {
          ws.close(4001, 'session_ended');
        } catch {
          /* ignore */
        }
      }
    }
    return { removed, released };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== '/lease/socket') return new Response('Not found', { status: 404 });
    if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }
    const deviceId = cleanDeviceId(request.headers.get('X-VSR-Device') || '');
    const sessionHash = request.headers.get('X-VSR-Session-Hash') || '';
    if (!deviceId || !sessionHash) {
      return new Response('Invalid socket session', { status: 400 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ deviceId, sessionHash });
    const protocols = (request.headers.get('Sec-WebSocket-Protocol') || '')
      .split(',')
      .map((part) => part.trim());
    const selectedProtocol = protocols.includes('vsr-session') ? 'vsr-session' : '';
    const headers = selectedProtocol ? { 'Sec-WebSocket-Protocol': selectedProtocol } : undefined;
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  async webSocketMessage(ws, rawMessage) {
    const attachment = this.socketAttachment(ws);
    const deviceId = cleanDeviceId(attachment.deviceId);
    const sessionHash = typeof attachment.sessionHash === 'string' ? attachment.sessionHash : '';
    if (!deviceId) return;
    let payload = null;
    try {
      const text = typeof rawMessage === 'string' ? rawMessage : new TextDecoder().decode(rawMessage);
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
    const action = payload && typeof payload.action === 'string' ? payload.action : '';
    const requestId =
      payload && typeof payload.requestId === 'string' ? payload.requestId : undefined;
    if (action === 'acquire') {
      const result = await this.acquireLease({ deviceId, sessionHash });
      this.sendSocket(ws, {
        type: 'lease',
        active: result?.active === true,
        locked: result?.locked === true,
        expiresAt: result?.expiresAt ?? null,
        ...(requestId ? { requestId } : {}),
      });
    } else if (action === 'takeover') {
      const result = await this.takeOverLease({ deviceId, sessionHash });
      this.sendSocket(ws, {
        type: 'lease',
        active: result?.active === true,
        locked: result?.locked === true,
        expiresAt: result?.expiresAt ?? null,
        ...(requestId ? { requestId } : {}),
      });
    } else if (action === 'release') {
      const result = await this.releaseLease({ deviceId });
      this.sendSocket(ws, {
        type: 'lease',
        active: false,
        locked: false,
        released: result?.released === true,
        ...(requestId ? { requestId } : {}),
      });
    }
  }

  async webSocketClose(ws) {
    const attachment = this.socketAttachment(ws);
    const deviceId = cleanDeviceId(attachment.deviceId);
    const sessionHash = typeof attachment.sessionHash === 'string' ? attachment.sessionHash : '';
    if (!deviceId) return;
    const now = Date.now();
    const state = await this.loadState();
    let changed = false;
    if (sessionHash && state.devices[deviceId] && state.devices[deviceId].sessionHash === sessionHash) {
      delete state.devices[deviceId];
      changed = true;
    }
    if (state.lease && state.lease.deviceId === deviceId) {
      const graceExpiry = Math.min(state.lease.expiresAt, now + SOCKET_CLOSE_GRACE_MS);
      state.lease.expiresAt = Math.max(now + 1, graceExpiry);
      changed = true;
      await this.scheduleLeaseAlarm(state.lease.expiresAt);
    }
    if (changed) await this.saveState(state);
  }

  async webSocketError(ws) {
    try {
      ws.close(1011, 'socket_error');
    } catch {
      /* ignore */
    }
  }

  async alarm() {
    const state = await this.loadState();
    if (!state.lease) return;
    if (state.lease.expiresAt > Date.now()) {
      await this.scheduleLeaseAlarm(state.lease.expiresAt);
      return;
    }
    state.lease = null;
    await this.saveState(state);
    await this.clearLeaseAlarm();
    this.broadcastSockets({ type: 'lease', released: true, active: false, locked: false });
  }
}

async function exchangeCode(request, env, code, state) {
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: env.REDIRECT_URI,
      grant_type: 'authorization_code',
    }),
  });
  if (!response.ok) {
    let detail = '';
    try {
      detail = String(await response.text());
    } catch {
      detail = '';
    }
    throw new Error(`Google token exchange failed (${response.status}): ${detail.slice(0, 200)}`);
  }
  return response.json();
}

async function refreshAccessToken(env, session) {
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: session.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!response.ok) {
    let code = '';
    try {
      const payload = await response.json();
      code = typeof payload.error === 'string' ? payload.error : '';
    } catch {
      code = '';
    }
    const error = new Error('Could not refresh Google access token.');
    error.googleError = code;
    error.status = response.status;
    throw error;
  }
  return response.json();
}

async function handleStart(request, env) {
  const state = randomToken(24);
  const query = new URL(request.url).searchParams;
  const requestedOrigin = query.get('origin') || env.APP_ORIGIN;
  const origin = allowedOrigins(env).includes(requestedOrigin) ? requestedOrigin : env.APP_ORIGIN;
  const mode = query.get('mode') === 'redirect' ? 'redirect' : 'popup';
  await env.OAUTH_KV.put(`state:${state}`, JSON.stringify({ createdAt: Date.now(), origin, mode }), {
    expirationTtl: STATE_MAX_AGE,
  });
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.REDIRECT_URI,
    response_type: 'code',
    scope: DRIVE_FILE_SCOPE,
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    state,
  });
  const response = new Response(null, {
    status: 302,
    headers: {
      Location: `${GOOGLE_AUTH_URL}?${params.toString()}`,
      'Cache-Control': 'no-store',
      'Set-Cookie': buildCookie(request, env, STATE_COOKIE, state, STATE_MAX_AGE),
    },
  });
  return response;
}

async function handleCallback(request, env) {
  const url = new URL(request.url);
  const error = url.searchParams.get('error');
  const code = url.searchParams.get('code') || '';
  const state = url.searchParams.get('state') || '';
  const cookies = parseCookies(request);
  const expectedState = cookies[STATE_COOKIE] || '';
  if (!state || !expectedState || state !== expectedState) {
    return redirectToApp(request, env, 'error', 'invalid_state');
  }
  const storedState = await env.OAUTH_KV.get(`state:${state}`);
  await env.OAUTH_KV.delete(`state:${state}`);
  if (!storedState) return redirectToApp(request, env, 'error', 'invalid_state');
  let stored = {};
  try {
    stored = JSON.parse(storedState);
  } catch {
    stored = {};
  }
  const origin =
    typeof stored.origin === 'string' && allowedOrigins(env).includes(stored.origin)
      ? stored.origin
      : env.APP_ORIGIN;
  const redirectMode = stored.mode === 'redirect';
  const fail = (detail) =>
    redirectMode
      ? redirectToConnect(request, env, origin, 'error', detail)
      : redirectToApp(request, env, 'error', detail, origin);
  if (error) return fail(error);
  if (!code) return fail('missing_code');

  let tokens;
  try {
    tokens = await exchangeCode(request, env, code, state);
  } catch (err) {
    console.error('OAuth exchange failed', err);
    return fail('exchange_failed');
  }
  if (typeof tokens.refresh_token !== 'string' || tokens.refresh_token === '') {
    return fail('missing_refresh_token');
  }
  const accountKey = await resolveAccountKey(tokens.access_token);
  const session = {
    refreshToken: tokens.refresh_token,
    createdAt: new Date().toISOString(),
  };
  if (accountKey) session.accountKey = accountKey;
  const sessionId = randomToken(32);
  await writeSession(env, sessionId, session);
  const finalPath = redirectMode ? '/connect.html' : '/oauth-callback.html';
  // Never put the durable session token in a URL. The app receives a
  // short-lived, single-use, origin-bound code instead. Production navigates
  // through the same-origin `/auth-api/session` bridge so the host-only cookie
  // is set on the app's own domain during a first-party navigation; local dev
  // exchanges the fragment code from JavaScript because it has no app route.
  const handoffCode = randomToken(24);
  await env.OAUTH_KV.put(
    `exchange:${await sha256(handoffCode)}`,
    JSON.stringify({
      sessionId,
      origin,
      createdAt: Date.now(),
      finalPath,
      redirectMode,
    }),
    { expirationTtl: 120 },
  );
  let target;
  if (origin === appOrigin(env)) {
    target = new URL(`${AUTH_API_PREFIX}/session`, origin);
    target.searchParams.set('code', handoffCode);
  } else {
    target = new URL(finalPath, origin);
    if (redirectMode) target.searchParams.set('auth', 'connected');
    else target.searchParams.set('status', 'connected');
    target.hash = `code=${encodeURIComponent(handoffCode)}`;
  }
  const headers = new Headers({
    Location: target.toString(),
    'Cache-Control': 'no-store',
  });
  headers.append('Set-Cookie', buildCookie(request, env, SESSION_COOKIE, sessionId, SESSION_MAX_AGE));
  headers.append('Set-Cookie', buildCookie(request, env, STATE_COOKIE, '', 0));
  return new Response(null, { status: 302, headers });
}

async function handleSessionExchange(request, env) {
  if (!isAllowedOrigin(request, env)) {
    return json({ error: 'origin_not_allowed' }, 403, corsHeaders(request, env));
  }
  const origin = request.headers.get('Origin') || '';
  const appRoute = isAppRouteRequest(request, env);
  const localDev = allowLocalDev(env) && isLocalDevOrigin(origin);
  if (!appRoute && !localDev) {
    return json({ error: 'not_supported' }, 403, corsHeaders(request, env));
  }
  const expectedOrigin = appRoute ? new URL(request.url).origin : origin;
  let payload = null;
  try {
    payload = await request.json();
  } catch {
    payload = null;
  }
  const code = payload && typeof payload.code === 'string' ? payload.code : '';
  if (!/^[A-Za-z0-9_-]{20,}$/.test(code)) {
    return json({ error: 'invalid_code' }, 401, corsHeaders(request, env));
  }
  const key = `exchange:${await sha256(code)}`;
  const stored = await env.OAUTH_KV.get(key, 'json');
  await env.OAUTH_KV.delete(key);
  if (
    !stored ||
    typeof stored !== 'object' ||
    typeof stored.sessionId !== 'string' ||
    stored.origin !== expectedOrigin ||
    !(await readSession(env, stored.sessionId))
  ) {
    return json({ error: 'invalid_code' }, 401, corsHeaders(request, env));
  }
  if (appRoute) {
    return json(
      { ok: true },
      200,
      {
        ...corsHeaders(request, env),
        'Set-Cookie': buildCookie(request, env, SESSION_COOKIE, stored.sessionId, SESSION_MAX_AGE),
      },
    );
  }
  return json({ session: stored.sessionId }, 200, corsHeaders(request, env));
}

async function handleSessionNavigation(request, env) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code') || '';
  const errorRedirect = (detail) => {
    const target = new URL('/connect.html', appOrigin(env));
    target.searchParams.set('auth', 'error');
    target.searchParams.set('detail', detail);
    return new Response(null, {
      status: 302,
      headers: {
        Location: target.toString(),
        'Cache-Control': 'no-store',
      },
    });
  };
  if (!/^[A-Za-z0-9_-]{20,}$/.test(code)) return errorRedirect('invalid_code');
  const key = `exchange:${await sha256(code)}`;
  const stored = await env.OAUTH_KV.get(key, 'json');
  await env.OAUTH_KV.delete(key);
  if (
    !stored ||
    typeof stored !== 'object' ||
    typeof stored.sessionId !== 'string' ||
    stored.origin !== appOrigin(env) ||
    !(await readSession(env, stored.sessionId))
  ) {
    return errorRedirect('invalid_code');
  }
  const finalPath =
    stored.redirectMode === true
      ? '/connect.html'
      : stored.finalPath === '/oauth-callback.html'
        ? '/oauth-callback.html'
        : '/connect.html';
  const target = new URL(finalPath, appOrigin(env));
  if (target.pathname === '/connect.html') {
    target.searchParams.set('auth', 'connected');
  } else {
    target.searchParams.set('status', 'connected');
  }
  target.searchParams.set('v', '2');
  return new Response(null, {
    status: 302,
    headers: {
      Location: target.toString(),
      'Cache-Control': 'no-store',
      'Set-Cookie': buildCookie(request, env, SESSION_COOKIE, stored.sessionId, SESSION_MAX_AGE),
    },
  });
}

async function handleLegacyHandoff(request, env) {
  if (!isAllowedOrigin(request, env)) {
    return json({ error: 'origin_not_allowed' }, 403, corsHeaders(request, env));
  }
  const origin = request.headers.get('Origin') || '';
  if (origin !== appOrigin(env)) {
    return json({ error: 'origin_not_allowed' }, 403, corsHeaders(request, env));
  }
  const resolved = await resolveSession(request, env);
  if (!resolved) {
    return json(
      { error: 'not_connected' },
      401,
      {
        ...corsHeaders(request, env),
        'Set-Cookie': buildCookie(request, env, SESSION_COOKIE, '', 0),
      },
    );
  }
  const code = randomToken(24);
  await env.OAUTH_KV.put(
    `exchange:${await sha256(code)}`,
    JSON.stringify({ sessionId: resolved.sessionId, origin, createdAt: Date.now() }),
    { expirationTtl: 120 },
  );
  return json({ code }, 200, corsHeaders(request, env));
}

async function handleToken(request, env) {
  if (!isAllowedOrigin(request, env)) {
    return json({ error: 'origin_not_allowed' }, 403, corsHeaders(request, env));
  }
  const resolved = await resolveSession(request, env);
  if (!resolved) {
    return json({ error: 'not_connected' }, 401, {
      ...corsHeaders(request, env),
      'Set-Cookie': buildCookie(request, env, SESSION_COOKIE, '', 0),
    });
  }
  const { sessionId, session } = resolved;
  try {
    const tokens = await refreshAccessToken(env, session);
    let changed = false;
    if (typeof tokens.refresh_token === 'string' && tokens.refresh_token !== '') {
      session.refreshToken = tokens.refresh_token;
      changed = true;
    }
    if (typeof session.accountKey !== 'string' || !session.accountKey) {
      const accountKey = await resolveAccountKey(tokens.access_token);
      if (accountKey) {
        session.accountKey = accountKey;
        changed = true;
      }
    }
    if (changed) await writeSession(env, sessionId, session);
    return json(
      { access_token: tokens.access_token, expires_in: tokens.expires_in },
      200,
      corsHeaders(request, env),
    );
  } catch (err) {
    if (err.googleError === 'invalid_grant') {
      await forgetCoordinatorSession(env, sessionId, session);
      await deleteSession(env, sessionId, session);
      return json({ error: 'reauth_required' }, 401, {
        ...corsHeaders(request, env),
        'Set-Cookie': buildCookie(request, env, SESSION_COOKIE, '', 0),
      });
    }
    console.error('Token refresh failed', err);
    return json({ error: 'refresh_failed' }, 502, corsHeaders(request, env));
  }
}

async function handleDisconnect(request, env) {
  if (!isAllowedOrigin(request, env)) {
    return json({ error: 'origin_not_allowed' }, 403, corsHeaders(request, env));
  }
  const resolved = await resolveSession(request, env);
  const sessionId = resolved?.sessionId ?? '';
  const session = resolved?.session ?? null;
  if (session) {
    // Delete only this device's session. Revoking the Google token would
    // invalidate the user's whole OAuth grant across all other devices.
    await forgetCoordinatorSession(env, sessionId, session);
    await deleteSession(env, sessionId, session);
  }
  return json(
    { ok: true },
    200,
    {
      ...corsHeaders(request, env),
      'Set-Cookie': buildCookie(request, env, SESSION_COOKIE, '', 0),
    },
  );
}

async function handleStatus(request, env) {
  if (!isAllowedOrigin(request, env)) {
    return json({ error: 'origin_not_allowed' }, 403, corsHeaders(request, env));
  }
  const resolved = await resolveSession(request, env);
  if (!resolved) return json({ connected: false }, 200, corsHeaders(request, env));
  const { sessionId, session } = resolved;
  const accountKey =
    typeof session.accountKey === 'string' && session.accountKey ? session.accountKey : null;
  let otherDevices = 0;
  let otherActiveDevices = 0;
  if (accountKey) {
    try {
      const coordinator = coordinatorFor(env, accountKey);
      if (coordinator) {
        const sessionHash = await sha256(sessionId);
        const deviceId = readDeviceId(request) || `session-${sessionHash.slice(0, 32)}`;
        const presence = await coordinator.status({ sessionHash, deviceId });
        otherDevices = typeof presence?.otherDevices === 'number' ? presence.otherDevices : 0;
        otherActiveDevices =
          typeof presence?.otherActiveDevices === 'number' ? presence.otherActiveDevices : 0;
      }
    } catch (err) {
      console.warn('Account presence lookup failed', err);
    }
  }
  return json(
    {
      connected: true,
      accountId: accountKey,
      otherDevices,
      otherActiveDevices,
    },
    200,
    corsHeaders(request, env),
  );
}

async function handleLease(request, env) {
  if (!isAllowedOrigin(request, env)) {
    return json({ error: 'origin_not_allowed' }, 403, corsHeaders(request, env));
  }
  const resolved = await resolveSession(request, env);
  if (!resolved) {
    return json({ error: 'not_connected' }, 401, {
      ...corsHeaders(request, env),
      'Set-Cookie': buildCookie(request, env, SESSION_COOKIE, '', 0),
    });
  }
  const deviceId = readDeviceId(request);
  if (!deviceId) return json({ error: 'invalid_device' }, 400, corsHeaders(request, env));
  let payload = null;
  try {
    payload = await request.json();
  } catch {
    payload = null;
  }
  const action = payload && typeof payload.action === 'string' ? payload.action : '';
  if (!['acquire', 'takeover', 'release'].includes(action)) {
    return json({ error: 'invalid_action' }, 400, corsHeaders(request, env));
  }
  const { sessionId, session } = resolved;
  const accountKey =
    typeof session.accountKey === 'string' && session.accountKey ? session.accountKey : null;
  const coordinator = coordinatorFor(env, accountKey);
  if (!accountKey || !coordinator) {
    return json(
      { supported: false, active: false, locked: false },
      200,
      corsHeaders(request, env),
    );
  }
  const sessionHash = await sha256(sessionId);
  if (action === 'release') {
    const result = await coordinator.releaseLease({ deviceId });
    return json(
      {
        supported: true,
        active: false,
        locked: false,
        released: result?.released === true,
      },
      200,
      corsHeaders(request, env),
    );
  }
  const input = { deviceId, sessionHash };
  const result =
    action === 'takeover'
      ? await coordinator.takeOverLease(input)
      : await coordinator.acquireLease(input);
  return json(
    {
      supported: true,
      active: result?.active === true,
      locked: result?.locked === true,
      expiresAt: typeof result?.expiresAt === 'number' ? result.expiresAt : null,
    },
    200,
    corsHeaders(request, env),
  );
}

async function handleLeaseSocket(request, env) {
  if (!isAllowedOrigin(request, env)) {
    return json({ error: 'origin_not_allowed' }, 403, corsHeaders(request, env));
  }
  if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
    return json({ error: 'upgrade_required' }, 426, corsHeaders(request, env));
  }
  const resolved = await resolveWebSocketSession(request, env);
  if (!resolved) {
    return json({ error: 'not_connected' }, 401, {
      ...corsHeaders(request, env),
      'Set-Cookie': buildCookie(request, env, SESSION_COOKIE, '', 0),
    });
  }
  const url = new URL(request.url);
  const deviceId = cleanDeviceId(url.searchParams.get('device') || readDeviceId(request));
  if (!deviceId) return json({ error: 'invalid_device' }, 400, corsHeaders(request, env));
  const { sessionId, session } = resolved;
  const accountKey =
    typeof session.accountKey === 'string' && session.accountKey ? session.accountKey : null;
  const coordinator = coordinatorFor(env, accountKey);
  if (!accountKey || !coordinator) {
    return json({ error: 'not_supported' }, 503, corsHeaders(request, env));
  }
  const sessionHash = await sha256(sessionId);
  const headers = new Headers(request.headers);
  headers.set('Upgrade', 'websocket');
  headers.set('Connection', 'Upgrade');
  headers.set('X-VSR-Device', deviceId);
  headers.set('X-VSR-Session-Hash', sessionHash);
  return coordinator.fetch(
    new Request('https://account-coordinator/lease/socket', { method: 'GET', headers }),
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const appRoute = isAppRouteRequest(request, env);
    let pathname = url.pathname;
    if (appRoute) {
      pathname = pathname.slice(AUTH_API_PREFIX.length) || '/';
      if (!pathname.startsWith('/')) pathname = `/${pathname}`;
    }
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...corsHeaders(request, env),
          'Access-Control-Max-Age': '600',
        },
      });
    }
    try {
      if (appRoute && pathname === '/auth/start' && request.method === 'GET') {
        const authOrigin = new URL(env.REDIRECT_URI).origin;
        const target = new URL(`/auth/start${url.search}`, authOrigin);
        return new Response(null, {
          status: 302,
          headers: { Location: target.toString(), 'Cache-Control': 'no-store' },
        });
      }
      if (pathname === '/health' && request.method === 'GET') {
        return withCors(json({ ok: true }), request, env);
      }
      if (pathname === '/auth/start' && request.method === 'GET') {
        return handleStart(request, env);
      }
      if (pathname === '/oauth/callback' && request.method === 'GET') {
        return handleCallback(request, env);
      }
      if (pathname === '/token' && request.method === 'GET') {
        return handleToken(request, env);
      }
      if (pathname === '/session/handoff' && request.method === 'POST' && !appRoute) {
        return withCors(await handleLegacyHandoff(request, env), request, env);
      }
      if (pathname === '/session' && request.method === 'GET' && appRoute) {
        return handleSessionNavigation(request, env);
      }
      if (pathname === '/session' && request.method === 'POST') {
        return handleSessionExchange(request, env);
      }
      if (pathname === '/status' && request.method === 'GET') {
        return withCors(await handleStatus(request, env), request, env);
      }
      if (pathname === '/lease' && request.method === 'POST') {
        return withCors(await handleLease(request, env), request, env);
      }
      if (pathname === '/lease/socket' && request.method === 'GET') {
        return handleLeaseSocket(request, env);
      }
      if (pathname === '/disconnect' && request.method === 'POST') {
        return withCors(await handleDisconnect(request, env), request, env);
      }
      return withCors(json({ error: 'not_found' }, 404), request, env);
    } catch (err) {
      console.error('Worker request failed', err);
      return withCors(json({ error: 'server_error' }, 500), request, env);
    }
  },
};
