import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { html } from 'hono/html';
import {
  ATTEMPT_COOKIE,
  ATTEMPT_TTL_SECONDS,
  Auth,
  AuthError,
  generateToken,
  hashToken,
  normalizeEmail,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  TOKEN_MAX_TTL_DAYS,
  type OidcSettings,
} from './auth.js';
import { metricsExporter, metricsWriter, type Exporter, type MetricsWriter } from './metrics.js';
import {
  MAX_DATA_VALUE_BYTES,
  type DataDocument,
  type DeviceSignin,
  type Lease,
  type NewSensor,
  type Reading,
  type ReadingKind,
  type Sensor,
  type SensorPatch,
  type SensorState,
  type SugarStorage,
  type User,
  type UserRole,
} from './store.js';

interface ReadingInput {
  sensorSerial: string;
  valueMgdl: number;
  kind: ReadingKind;
  lifeCount: number;
  measuredAt: number | null;
  quality: number | null;
}

export const VERSION = '0.2.0';

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_LIFE_COUNT = 1_000_000;
export const MIN_TIMESTAMP = 946_684_800;
export const MAX_TIMESTAMP = 4_102_444_800;
export const MIN_VALUE_MGDL = 1;
export const MAX_VALUE_MGDL = 2000;
export const MAX_QUALITY = 65_535;
const MAX_SERIAL = 128;
const MAX_ACCOUNT_ID = 128;
const MAX_USER_ACCOUNT_ID = 64;
const MAX_LABEL = 200;
const MAX_DEVICE_ID = 128;
const MAX_DEVICE_NAME = 200;
const MAX_DEVICE_CLIENT = 100;
const MAX_TOKEN_NAME = 100;
const DEVICE_CONFIRM_TTL_SECONDS = 5 * 60;
const DEVICE_START_WINDOW_SECONDS = 60 * 60;
const DEVICE_START_LIMIT_PER_IP = 10;
const DEVICE_ACTIVE_LIMIT_PER_IP = 5;
const DEVICE_PENDING_LIMIT_PER_USER = 5;
const DEVICE_SIGNIN_TOKEN_PREFIX = 'Device sign-in: ';
const NAMESPACE_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export interface AppOptions {
  store: SugarStorage;
  /** Legacy household bearer token (maps to the bootstrap user). */
  token?: string;
  oidc?: OidcSettings;
  metrics?: MetricsWriter;
  exporter?: Exporter;
  now?: () => number;
  version?: string;
  fetch?: typeof fetch;
  log?: (message: string) => void;
  auth?: Auth;
}

const READING_KINDS: readonly ReadingKind[] = ['realtime', 'historic', 'clinical'];
const SENSOR_STATES: readonly SensorState[] = ['active', 'ended'];
const USER_ROLES: readonly UserRole[] = ['admin', 'member'];
const HEX32 = /^[0-9a-fA-F]{32}$/;
const HEX8 = /^[0-9a-fA-F]{8}$/;
const WINDOWS: Record<string, number> = {
  '1h': 3600,
  '6h': 6 * 3600,
  '24h': 24 * 3600,
  '7d': 7 * 86400,
  '14d': 14 * 86400,
};
const DEFAULT_WINDOW = '24h';
const DEFAULT_LEASE_TTL_SECONDS = 120;
const MAX_LEASE_TTL_SECONDS = 3600;
const DEFAULT_LIMIT = 2000;
const MAX_LIMIT = 10000;

/** First 4 ASCII bytes of the user's account ID read big-endian as uint32. */
export function deriveReceiverId(accountId: string): number | null {
  if (accountId.length < 4) return null;
  for (let i = 0; i < 4; i += 1) {
    const code = accountId.charCodeAt(i);
    if (code > 0x7f) return null;
  }
  return accountId.charCodeAt(0) * 0x1000000 + accountId.charCodeAt(1) * 0x10000 + accountId.charCodeAt(2) * 0x100 + accountId.charCodeAt(3);
}

/** A user's Lingo account ID: null to clear, otherwise at least 4 ASCII characters (like deriveReceiverId). */
function parseUserAccountId(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new Invalid('invalid_request', 'accountId must be a string or null');
  const trimmed = value.trim();
  if (trimmed.length > MAX_USER_ACCOUNT_ID) {
    throw new Invalid('invalid_request', `accountId must be at most ${MAX_USER_ACCOUNT_ID} characters`);
  }
  if (deriveReceiverId(trimmed) === null) throw new Invalid('invalid_request', 'accountId must be at least 4 ASCII characters');
  return trimmed;
}

class Invalid extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);

function requireString(body: Record<string, unknown>, field: string, maxLength: number): string {
  const value = body[field];
  if (typeof value !== 'string' || value.length === 0) throw new Invalid('invalid_request', `${field} must be a non-empty string`);
  if (value.length > maxLength) throw new Invalid('invalid_request', `${field} must be at most ${maxLength} characters`);
  return value;
}

function optionalString(value: unknown, field: string, maxLength: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new Invalid('invalid_request', `${field} must be a string or null`);
  if (value.length > maxLength) throw new Invalid('invalid_request', `${field} must be at most ${maxLength} characters`);
  return value;
}

function timestamp(value: unknown, field: string): number {
  if (!isInt(value) || value < MIN_TIMESTAMP || value > MAX_TIMESTAMP) {
    throw new Invalid('invalid_request', `${field} must be an integer between ${MIN_TIMESTAMP} and ${MAX_TIMESTAMP}`);
  }
  return value;
}

function parseNewSensor(body: Record<string, unknown>): NewSensor {
  const serial = requireString(body, 'serial', MAX_SERIAL);
  if (serial.trim().length === 0) throw new Invalid('invalid_request', 'serial must be non-empty');
  const accountId = requireString(body, 'accountId', MAX_ACCOUNT_ID);
  const receiverId = deriveReceiverId(accountId);
  if (receiverId === null) throw new Invalid('invalid_request', 'accountId must be at least 4 ASCII characters');
  const kAuth = requireString(body, 'kAuth', 32);
  if (!HEX32.test(kAuth)) throw new Invalid('invalid_request', 'kAuth must be 32 hex characters');
  const blePin = requireString(body, 'blePin', 8);
  if (!HEX8.test(blePin)) throw new Invalid('invalid_request', 'blePin must be 8 hex characters');
  const activationTime = timestamp(body['activationTime'], 'activationTime');
  const label = optionalString(body['label'], 'label', MAX_LABEL);
  return {
    serial,
    accountId,
    receiverId,
    kAuth: kAuth.toLowerCase(),
    blePin: blePin.toLowerCase(),
    activationTime,
    label: label ?? null,
  };
}

function parseSensorPatch(body: Record<string, unknown>): SensorPatch {
  const patch: SensorPatch = {};
  const label = optionalString(body['label'], 'label', MAX_LABEL);
  if (label !== undefined) patch.label = label;
  const state = body['state'];
  if (state !== undefined) {
    if (typeof state !== 'string' || !SENSOR_STATES.includes(state as SensorState)) {
      throw new Invalid('invalid_request', 'state must be "active" or "ended"');
    }
    patch.state = state as SensorState;
  }
  const kAuth = body['kAuth'];
  if (kAuth !== undefined) {
    if (typeof kAuth !== 'string' || !HEX32.test(kAuth)) throw new Invalid('invalid_request', 'kAuth must be 32 hex characters');
    patch.kAuth = kAuth.toLowerCase();
  }
  const blePin = body['blePin'];
  if (blePin !== undefined) {
    if (typeof blePin !== 'string' || !HEX8.test(blePin)) throw new Invalid('invalid_request', 'blePin must be 8 hex characters');
    patch.blePin = blePin.toLowerCase();
  }
  if (Object.keys(patch).length === 0) throw new Invalid('invalid_request', 'nothing to change');
  return patch;
}

function parseReading(raw: unknown, index: number): ReadingInput {
  const at = `readings[${index}]`;
  if (!isRecord(raw)) throw new Invalid('invalid_request', `${at} must be an object`);
  const sensorSerial = raw['sensorSerial'];
  if (typeof sensorSerial !== 'string' || sensorSerial.length === 0 || sensorSerial.length > MAX_SERIAL) {
    throw new Invalid('invalid_request', `${at}.sensorSerial must be a non-empty string of at most ${MAX_SERIAL} characters`);
  }
  const valueMgdl = raw['valueMgdl'];
  if (typeof valueMgdl !== 'number' || !Number.isFinite(valueMgdl) || valueMgdl < MIN_VALUE_MGDL || valueMgdl > MAX_VALUE_MGDL) {
    throw new Invalid('invalid_request', `${at}.valueMgdl must be a number between ${MIN_VALUE_MGDL} and ${MAX_VALUE_MGDL}`);
  }
  const kind = raw['kind'];
  if (typeof kind !== 'string' || !READING_KINDS.includes(kind as ReadingKind)) {
    throw new Invalid('invalid_request', `${at}.kind must be one of ${READING_KINDS.join(', ')}`);
  }
  const lifeCount = raw['lifeCount'];
  if (!isInt(lifeCount) || lifeCount < 0 || lifeCount > MAX_LIFE_COUNT) {
    throw new Invalid('invalid_request', `${at}.lifeCount must be an integer between 0 and ${MAX_LIFE_COUNT}`);
  }
  const measuredAt = raw['measuredAt'];
  if (measuredAt !== undefined && measuredAt !== null) timestamp(measuredAt, `${at}.measuredAt`);
  const quality = raw['quality'];
  if (quality !== undefined && quality !== null && (!isInt(quality) || quality < 0 || quality > MAX_QUALITY)) {
    throw new Invalid('invalid_request', `${at}.quality must be an integer between 0 and ${MAX_QUALITY}`);
  }
  return {
    sensorSerial,
    valueMgdl,
    kind: kind as ReadingKind,
    lifeCount,
    measuredAt: (measuredAt as number | null | undefined) ?? null,
    quality: (quality as number | null | undefined) ?? null,
  };
}

function parseIntegerParam(value: string, name: string): number {
  if (!/^-?\d+$/.test(value)) throw new Invalid('invalid_request', `${name} must be an integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Invalid('invalid_request', `${name} is out of range`);
  return parsed;
}

type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 410 | 412 | 413 | 429 | 500 | 502;
type ErrorBody = { error: { code: string; message: string; holder?: Lease; current?: DataDocument | null } };

const fail = (c: Context, status: ErrorStatus, code: string, message: string, extra?: { holder?: Lease; current?: DataDocument | null }) =>
  c.json({ error: { code, message, ...extra } } satisfies ErrorBody, status);

const digest = (value: string) => createHash('sha256').update(value).digest();

async function readJson(c: Context): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new Invalid('invalid_request', 'request body must be JSON');
  }
  if (!isRecord(body)) throw new Invalid('invalid_request', 'request body must be a JSON object');
  return body;
}

/** Like readJson, but an empty body (no JSON sent) is an empty object. */
async function readOptionalJson(c: Context): Promise<Record<string, unknown>> {
  const raw = await c.req.text();
  if (raw.trim() === '') return {};
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new Invalid('invalid_request', 'request body must be JSON');
  }
  if (!isRecord(body)) throw new Invalid('invalid_request', 'request body must be a JSON object');
  return body;
}

const param = (c: Context, name: string): string => c.req.param(name) ?? '';

const publicUser = (user: User) => ({
  id: user.id,
  email: user.email,
  name: user.name,
  role: user.role,
  bootstrap: user.bootstrap,
  accountId: user.accountId,
});

const safeEqual = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

type Variables = {
  user: User;
  authKind: 'legacy' | 'token' | 'session';
  csrf?: string;
};

function isSecureRequest(c: Context, publicUrl: string | undefined): boolean {
  if (publicUrl?.startsWith('https://')) return true;
  if (c.req.header('x-forwarded-proto') === 'https') return true;
  return c.req.url.startsWith('https://');
}

export function createApp(options: AppOptions) {
  const { store } = options;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const version = options.version ?? VERSION;
  const metrics = options.metrics ?? metricsWriter({ url: process.env['VM_URL'] });
  const exporter = options.exporter ?? metricsExporter(store, metrics);
  const log = options.log ?? ((message: string) => console.warn(message));
  const auth =
    options.auth ??
    new Auth({
      store,
      legacyToken: options.token,
      oidc: options.oidc,
      now,
      fetch: options.fetch,
      log,
    });
  const app = new Hono<{ Variables: Variables }>();

  app.onError((error, c) => {
    if (error instanceof Invalid) return fail(c, 400, error.code, error.message);
    if (error instanceof AuthError) return fail(c, error.status, error.code, error.message);
    log(`unhandled error: ${error instanceof Error ? error.message : String(error)}`);
    return fail(c, 500, 'internal_error', 'internal server error');
  });

  app.use(
    '*',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => fail(c, 413, 'payload_too_large', `request body must be at most ${MAX_BODY_BYTES} bytes`),
    }),
  );

  app.notFound((c) => fail(c, 404, 'not_found', 'no such endpoint'));

  // Public endpoints

  app.get('/healthz', (c) => c.json({ ok: true, version }));

  // Authentication for every non-public route: a bearer token (legacy household token or a
  // personal access token) or a signed-in web session. Route groups below narrow which
  // credential they accept (the data API takes only a bearer token).

  const PUBLIC_PATHS = new Set([
    '/healthz',
    '/auth/login',
    '/auth/callback',
    '/auth/device/start',
    '/auth/device/token',
    '/auth/device/confirm',
  ]);
  const isPublic = (c: Context) => PUBLIC_PATHS.has(c.req.path) || (c.req.method === 'GET' && c.req.path === '/');

  app.use('*', async (c, next) => {
    if (isPublic(c)) return next();
    const authorization = c.req.header('authorization');
    if (authorization !== undefined) {
      const resolved = auth.authenticate(authorization);
      if (!resolved) return fail(c, 401, 'unauthorized', 'missing or invalid bearer token');
      c.set('user', resolved.user);
      c.set('authKind', resolved.kind);
      return next();
    }
    const session = auth.authenticateSession(getCookie(c, SESSION_COOKIE));
    if (!session) return fail(c, 401, 'unauthorized', 'missing or invalid bearer token');
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const origin = c.req.header('origin');
      const sameOrigin = origin !== undefined && auth.publicUrl !== '' && origin === new URL(auth.publicUrl).origin;
      let csrfOk: boolean;
      if (c.req.path.startsWith('/account/') || c.req.path === '/auth/logout') {
        const form = await c.req.parseBody();
        const supplied = typeof form['csrf'] === 'string' ? form['csrf'] : '';
        csrfOk = supplied !== '' && safeEqual(supplied, session.csrf);
      } else {
        const supplied = c.req.header('x-csrf-token');
        csrfOk = supplied !== undefined && safeEqual(supplied, session.csrf);
      }
      if (!csrfOk && !sameOrigin) return fail(c, 403, 'forbidden', 'missing CSRF token');
    }
    c.set('user', session.user);
    c.set('authKind', 'session');
    c.set('csrf', session.csrf);
    return next();
  });

  const requireBearer = async (c: Context<{ Variables: Variables }>, next: () => Promise<void>) => {
    if (c.get('authKind') === 'session') return fail(c, 401, 'unauthorized', 'the data API requires a bearer token');
    return next();
  };

  const requireAccount = async (c: Context<{ Variables: Variables }>, next: () => Promise<void>) => next();

  const requireAdmin = async (c: Context<{ Variables: Variables }>, next: () => Promise<void>) => {
    if (c.get('user').role !== 'admin') return fail(c, 403, 'forbidden', 'admin role required');
    return next();
  };

  // OIDC sign-in for the browser

  const attemptKey = createHash('sha256').update(`sugar:attempt:${options.oidc?.clientSecret ?? ''}`).digest();
  const signAttempt = (payload: string) => `${payload}.${createHmac('sha256', attemptKey).update(payload).digest('base64url')}`;
  const readAttempt = (raw: string | undefined): { state: string; nonce: string; verifier: string; expiresAt: number; next?: string } | null => {
    if (!raw) return null;
    const dot = raw.lastIndexOf('.');
    if (dot <= 0) return null;
    const payload = raw.slice(0, dot);
    const expected = signAttempt(payload).slice(dot + 1);
    const supplied = raw.slice(dot + 1);
    if (expected.length !== supplied.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(supplied))) return null;
    try {
      return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { state: string; nonce: string; verifier: string; expiresAt: number; next?: string };
    } catch {
      return null;
    }
  };

  /** Only the device confirmation page may be a post-login destination; anything else goes to `/`. */
  const safeNext = (raw: string | undefined): string | undefined =>
    raw !== undefined && raw.startsWith('/auth/device/confirm') && !raw.startsWith('//') ? raw : undefined;

  const setSessionCookie = (c: Context, sessionId: string) => {
    setCookie(c, SESSION_COOKIE, sessionId, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isSecureRequest(c, auth.publicUrl),
      path: '/',
      maxAge: SESSION_TTL_SECONDS,
    });
  };

  app.get('/auth/login', async (c) => {
    if (!auth.oidcEnabled) return fail(c, 404, 'oidc_disabled', 'OIDC sign-in is not configured');
    const attempt = await auth.beginLogin();
    const next = safeNext(c.req.query('next'));
    const payload = Buffer.from(
      JSON.stringify({ state: attempt.state, nonce: attempt.nonce, verifier: attempt.verifier, expiresAt: attempt.expiresAt, ...(next ? { next } : {}) }),
    ).toString('base64url');
    setCookie(c, ATTEMPT_COOKIE, signAttempt(payload), {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isSecureRequest(c, auth.publicUrl),
      path: '/auth',
      maxAge: ATTEMPT_TTL_SECONDS,
    });
    return c.redirect(attempt.url);
  });

  app.get('/auth/callback', async (c) => {
    if (!auth.oidcEnabled) return fail(c, 404, 'oidc_disabled', 'OIDC sign-in is not configured');
    const raw = getCookie(c, ATTEMPT_COOKIE);
    deleteCookie(c, ATTEMPT_COOKIE, { path: '/auth' });
    const attempt = readAttempt(raw);
    if (!attempt || attempt.expiresAt <= now()) {
      return fail(c, 400, 'invalid_request', 'sign-in expired; start again at /auth/login');
    }
    const currentUrl = `${auth.publicUrl}${new URL(c.req.url).pathname}${new URL(c.req.url).search}`;
    const session = await auth.completeLogin({
      currentUrl,
      state: attempt.state,
      nonce: attempt.nonce,
      verifier: attempt.verifier,
    });
    setSessionCookie(c, session.sessionId);
    return c.redirect(safeNext(attempt.next) ?? '/');
  });

  app.post('/auth/logout', requireAccount, async (c) => {
    const sessionId = getCookie(c, SESSION_COOKIE);
    if (sessionId) store.deleteSession(sessionId);
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.body(null, 204);
  });

  // OAuth 2.0 device authorization for the iOS app (no browser session on the phone):
  // the app calls /auth/device/start with its device name, shows the user code, and polls
  // /auth/device/token. After the provider approves, the server does not mint yet: the signed-in
  // person must first confirm the named device at /auth/device/confirm on this origin. Only then
  // does the next poll mint a PAT with a bounded lifetime (never an eternal token).

  const deviceCodeHash = (deviceCode: string) => createHash('sha256').update(`sugar:device:${deviceCode}`).digest('hex');
  const deviceIp = (c: Context) => c.req.header('x-real-ip')?.trim() || 'unknown';
  const deviceIpHash = (c: Context) => createHash('sha256').update(`sugar:device-ip:${deviceIp(c)}`).digest('hex');
  const cleanDeviceName = (raw: string | null | undefined): string | null => {
    if (raw === null || raw === undefined) return null;
    const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    return cleaned === '' ? null : cleaned;
  };
  const deviceSigninTokenName = (deviceName: string | null): string =>
    deviceName === null ? 'Device sign-in' : `${DEVICE_SIGNIN_TOKEN_PREFIX}${deviceName}`.slice(0, MAX_TOKEN_NAME);
  const pendingConfirmation = (record: DeviceSignin, currentTime: number, user: User | null) => ({
    status: 'pending_confirmation',
    confirmId: record.id,
    confirmUrl: `${auth.publicUrl}/auth/device/confirm?id=${encodeURIComponent(record.id)}`,
    deviceName: record.deviceName,
    expiresIn: Math.max(0, record.expiresAt - currentTime),
    tokenExpiresInDays: auth.deviceTokenDays,
    ...(user ? { user: publicUser(user) } : {}),
  });

  app.post('/auth/device/start', async (c) => {
    if (!auth.oidcEnabled) return fail(c, 404, 'oidc_disabled', 'OIDC sign-in is not configured');
    const body = await readOptionalJson(c);
    const deviceName = cleanDeviceName(optionalString(body['deviceName'], 'deviceName', MAX_DEVICE_NAME));
    const client = cleanDeviceName(optionalString(body['client'], 'client', MAX_DEVICE_CLIENT));
    const currentTime = now();
    const ipHash = deviceIpHash(c);
    if (store.countDeviceSigninsByIp(ipHash, currentTime - DEVICE_START_WINDOW_SECONDS) >= DEVICE_START_LIMIT_PER_IP) {
      return fail(c, 429, 'rate_limited', 'too many device sign-in attempts from this address; try again later');
    }
    if (store.countActiveDeviceSigninsByIp(ipHash, currentTime) >= DEVICE_ACTIVE_LIMIT_PER_IP) {
      return fail(c, 429, 'too_many_pending', 'too many device sign-ins are already waiting from this address');
    }
    // Rows that expired more than a rate window ago are pruned; recent ones still count toward the limit.
    store.deleteExpiredDeviceSignins(currentTime - DEVICE_START_WINDOW_SECONDS);
    const started = await auth.beginDevice();
    const record = store.createDeviceSignin({
      id: `dev_${randomBytes(16).toString('base64url')}`,
      deviceCodeHash: deviceCodeHash(started.deviceCode),
      deviceName,
      client,
      ipHash,
      createdAt: currentTime,
      expiresAt: currentTime + started.expiresIn,
    });
    if (!record) return fail(c, 502, 'oidc_unavailable', 'could not record the device sign-in');
    return c.json({
      deviceCode: started.deviceCode,
      userCode: started.userCode,
      verificationUri: started.verificationUri,
      verificationUriComplete: started.verificationUriComplete,
      expiresIn: started.expiresIn,
      interval: started.interval,
    });
  });

  app.post('/auth/device/token', async (c) => {
    if (!auth.oidcEnabled) return fail(c, 404, 'oidc_disabled', 'OIDC sign-in is not configured');
    const body = await readJson(c);
    const deviceCode = requireString(body, 'deviceCode', 512);
    const currentTime = now();
    const record = store.getDeviceSigninByCodeHash(deviceCodeHash(deviceCode));
    if (record && record.status === 'consumed') return fail(c, 410, 'expired', 'this sign-in was already completed; start again');
    if (record && record.status !== 'consumed' && record.expiresAt <= currentTime) {
      return fail(c, 410, 'expired', 'the sign-in code expired; start again');
    }
    if (record?.status === 'denied') return fail(c, 403, 'denied', 'sign-in was denied');
    if (record?.status === 'pending') {
      return c.json(pendingConfirmation(record, currentTime, record.userId ? store.getUser(record.userId) : null), 202);
    }
    if (record?.status === 'approved') {
      const user = record.userId ? store.getUser(record.userId) : null;
      if (!user) return fail(c, 410, 'expired', 'the sign-in code expired; start again');
      if (!store.consumeDeviceSignin(record.id, currentTime)) return fail(c, 410, 'expired', 'this sign-in was already completed; start again');
      const minted = mintToken(user.id, deviceSigninTokenName(record.deviceName), auth.deviceTokenDays);
      return c.json({
        status: 'ok',
        token: minted.token,
        tokenId: minted.meta.id,
        expiresAt: minted.meta.expiresAt,
        user: publicUser(user),
      });
    }

    // No confirmation record (e.g. the server restarted): still never mint without the browser
    // confirmation; start a fresh one for the provider-approved user.
    const polled = await auth.pollDevice(deviceCode);
    if (polled.status === 'pending') return c.json({ status: 'pending' }, 202);
    if (polled.status === 'slow_down') return c.json({ status: 'slow_down' }, 202);
    if (polled.status === 'expired') return fail(c, 410, 'expired', 'the sign-in code expired; start again');
    if (polled.status === 'denied') return fail(c, 403, 'denied', polled.error ?? 'sign-in was not allowed');
    if (polled.status === 'error' || !polled.user) return fail(c, 502, 'oidc_unavailable', polled.error ?? 'the sign-in provider failed');
    if (store.countPendingDeviceSigninsForUser(polled.user.id, currentTime) >= DEVICE_PENDING_LIMIT_PER_USER) {
      return fail(c, 429, 'too_many_pending', 'too many device sign-ins are already waiting for confirmation');
    }
    const deviceName = cleanDeviceName(optionalString(body['deviceName'], 'deviceName', MAX_DEVICE_NAME));
    const confirmExpiresAt = currentTime + DEVICE_CONFIRM_TTL_SECONDS;
    const pending = record
      ? store.startDeviceSigninConfirmation(record.id, polled.user.id, deviceName, confirmExpiresAt, currentTime)
      : store.createDeviceSignin({
          id: `dev_${randomBytes(16).toString('base64url')}`,
          deviceCodeHash: deviceCodeHash(deviceCode),
          deviceName,
          client: cleanDeviceName(optionalString(body['client'], 'client', MAX_DEVICE_CLIENT)),
          ipHash: deviceIpHash(c),
          userId: polled.user.id,
          status: 'pending',
          createdAt: currentTime,
          expiresAt: confirmExpiresAt,
        });
    if (!pending) {
      const raced = record ? store.getDeviceSignin(record.id) : null;
      if (raced?.status !== 'pending') return fail(c, 410, 'expired', 'the sign-in code expired; start again');
      return c.json(pendingConfirmation(raced, currentTime, raced.userId ? store.getUser(raced.userId) : null), 202);
    }
    return c.json(pendingConfirmation(pending, currentTime, polled.user), 202);
  });

  // Browser confirmation of a device sign-in: requires a signed-in Sugar session and the CSRF
  // token (hidden form field, or Origin on PUBLIC_URL). Shows which device is asking first.

  const deviceConfirmPage = (record: { id: string; deviceName: string | null; client: string | null }, csrf: string, user: User): string => {
    const device = record.deviceName ?? 'Unnamed device';
    const days = auth.deviceTokenDays;
    return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Confirm device sign-in — Sugar</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; padding: 0 1rem; }
  .device { font-size: 1.25rem; font-weight: 600; word-break: break-word; }
  button { font: inherit; padding: 0.4rem 1rem; margin-right: 0.5rem; }
</style>
<body>
<h1>Approve sign-in for <span class="device">${escapeHtml(device)}</span>?</h1>
<p>A device is asking to sign in to Sugar as <strong>${escapeHtml(user.email || user.name || user.id)}</strong>.</p>
<p>If you approve, it receives a personal access token named <code>${escapeHtml(deviceSigninTokenName(record.deviceName))}</code> that expires in ${days} day${days === 1 ? '' : 's'}. You can revoke it later on the account page.</p>
${record.client ? `<p>Client: ${escapeHtml(record.client)}</p>` : ''}
<p>Only approve if you just started this sign-in and recognise the device. Otherwise deny it.</p>
<form method="post" action="/auth/device/confirm" style="display:inline">
  <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
  <input type="hidden" name="id" value="${escapeHtml(record.id)}">
  <input type="hidden" name="decision" value="approve">
  <button type="submit">Approve</button>
</form>
<form method="post" action="/auth/device/confirm" style="display:inline">
  <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
  <input type="hidden" name="id" value="${escapeHtml(record.id)}">
  <input type="hidden" name="decision" value="deny">
  <button type="submit">Deny</button>
</form>
</body>
</html>`;
  };

  const deviceMessagePage = (title: string, message: string): string =>
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)} — Sugar</title><body style="font: 16px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; padding: 0 1rem"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><p><a href="/">Back to Sugar</a></p></body></html>`;

  app.get('/auth/device/confirm', (c) => {
    if (!auth.oidcEnabled) return fail(c, 404, 'oidc_disabled', 'OIDC sign-in is not configured');
    const session = auth.authenticateSession(getCookie(c, SESSION_COOKIE));
    const id = c.req.query('id') ?? '';
    if (!session) {
      const here = id === '' ? '/auth/device/confirm' : `/auth/device/confirm?id=${encodeURIComponent(id)}`;
      return c.redirect(`/auth/login?next=${encodeURIComponent(here)}`);
    }
    const record = id === '' ? null : store.getDeviceSignin(id);
    if (!record || record.status !== 'pending' || record.expiresAt <= now()) {
      return c.html(deviceMessagePage('Sign-in request not found', 'This device sign-in request does not exist, was already decided, or has expired. Start again from the app.'), 404);
    }
    if (record.userId !== session.user.id) {
      return c.html(deviceMessagePage('Not your request', 'This device sign-in was approved by a different account. Only that account can confirm it.'), 403);
    }
    return c.html(deviceConfirmPage(record, session.csrf, session.user));
  });

  app.post('/auth/device/confirm', async (c) => {
    if (!auth.oidcEnabled) return fail(c, 404, 'oidc_disabled', 'OIDC sign-in is not configured');
    const session = auth.authenticateSession(getCookie(c, SESSION_COOKIE));
    if (!session) return fail(c, 401, 'unauthorized', 'sign in to Sugar before confirming a device');
    const form = await c.req.parseBody();
    const origin = c.req.header('origin');
    const sameOrigin = origin !== undefined && auth.publicUrl !== '' && origin === new URL(auth.publicUrl).origin;
    const supplied = typeof form['csrf'] === 'string' ? form['csrf'] : '';
    const csrfOk = supplied !== '' && safeEqual(supplied, session.csrf);
    if (!csrfOk && !sameOrigin) return fail(c, 403, 'forbidden', 'missing CSRF token');
    const id = typeof form['id'] === 'string' ? form['id'] : '';
    const decision = typeof form['decision'] === 'string' ? form['decision'] : '';
    if (id === '' || (decision !== 'approve' && decision !== 'deny')) {
      return fail(c, 400, 'invalid_request', 'id and decision ("approve" or "deny") are required');
    }
    const record = store.getDeviceSignin(id);
    if (!record || record.userId !== session.user.id) return fail(c, 404, 'not_found', 'no such device sign-in request');
    const decided = store.decideDeviceSignin(id, decision === 'approve' ? 'approved' : 'denied', now());
    if (!decided) {
      return c.html(
        deviceMessagePage('Sign-in request expired', 'This device sign-in request was already decided or has expired. Start again from the app.'),
        410,
      );
    }
    if (decided.status === 'denied') {
      return c.html(deviceMessagePage('Sign-in denied', 'The device was not signed in. You can close this page.'), 200);
    }
    return c.html(deviceMessagePage('Device approved', 'You can return to the app now. It will finish signing in on its next check.'), 200);
  });

  function mintToken(userId: string, name: string, expiresInDays: number | null): { token: string; meta: { id: string; name: string; createdAt: number; expiresAt: number | null } } {
    const raw = generateToken();
    const id = `tok_${createHash('sha256').update(`${raw}:${now()}`).digest('hex').slice(0, 16)}`;
    const createdAt = now();
    const expiresAt = expiresInDays === null ? null : createdAt + expiresInDays * 86400;
    const created = store.createToken({ id, userId, name, hash: hashToken(raw), createdAt, expiresAt });
    if (!created) throw new Invalid('invalid_request', 'could not create token');
    return { token: raw, meta: { id: created.id, name: created.name, createdAt: created.createdAt, expiresAt: created.expiresAt } };
  }

  // Account endpoints (bearer or session)

  app.get('/me', requireAccount, (c) => c.json({ user: publicUser(c.get('user')) }));

  app.patch('/me', requireAccount, async (c) => {
    const body = await readJson(c);
    if (!('accountId' in body)) throw new Invalid('invalid_request', 'accountId is required (a string or null)');
    const accountId = parseUserAccountId(body['accountId']);
    const updated = store.setUserAccountId(c.get('user').id, accountId);
    if (!updated) return fail(c, 404, 'not_found', 'user not found');
    return c.json({ user: publicUser(updated) });
  });

  app.get('/me/tokens', requireAccount, (c) => {
    const user = c.get('user');
    return c.json({
      tokens: store.listTokens(user.id).map((token) => ({
        id: token.id,
        name: token.name,
        createdAt: token.createdAt,
        lastUsedAt: token.lastUsedAt,
        expiresAt: token.expiresAt,
      })),
    });
  });

  app.post('/me/tokens', requireAccount, async (c) => {
    const user = c.get('user');
    const body = await readJson(c);
    const name = requireString(body, 'name', MAX_TOKEN_NAME);
    const rawDays = body['expiresInDays'];
    let expiresInDays: number | null = null;
    if (rawDays !== undefined && rawDays !== null) {
      if (!isInt(rawDays) || rawDays <= 0 || rawDays > TOKEN_MAX_TTL_DAYS) {
        throw new Invalid('invalid_request', `expiresInDays must be an integer between 1 and ${TOKEN_MAX_TTL_DAYS}`);
      }
      expiresInDays = rawDays;
    }
    if (store.countActiveTokens(user.id, now()) >= 100) {
      return fail(c, 409, 'token_limit', 'too many active tokens; revoke one first');
    }
    const minted = mintToken(user.id, name, expiresInDays);
    return c.json(minted, 201);
  });

  app.delete('/me/tokens/:id', requireAccount, (c) => {
    const user = c.get('user');
    const revoked = store.revokeToken(user.id, param(c, 'id'), now());
    if (!revoked) return fail(c, 404, 'not_found', 'token not found');
    return c.body(null, 204);
  });

  app.post('/me/tokens/revoke-all', requireAccount, (c) => {
    const user = c.get('user');
    return c.json({ revoked: store.revokeAllTokens(user.id, now()) });
  });

  // Per-user key/value data store for app settings, backfill anchors, device lists.

  app.get('/me/data', requireAccount, (c) => {
    const user = c.get('user');
    const namespace = c.req.query('namespace');
    if (namespace !== undefined && !NAMESPACE_PATTERN.test(namespace)) {
      throw new Invalid('invalid_request', 'namespace must match [A-Za-z0-9._-]{1,64}');
    }
    const sinceRaw = c.req.query('since');
    let since: number | undefined;
    if (sinceRaw !== undefined) {
      since = parseIntegerParam(sinceRaw, 'since');
      if (since < 0) throw new Invalid('invalid_request', 'since must be non-negative');
    }
    return c.json({ documents: store.listData(user.id, namespace, since), now: now() });
  });

  app.get('/me/data/:namespace/:key', requireAccount, (c) => {
    const namespace = parseNamespace(param(c, 'namespace') ?? '');
    const key = parseKey(param(c, 'key') ?? '');
    const doc = store.getData(c.get('user').id, namespace, key);
    if (!doc) return fail(c, 404, 'not_found', 'no such document');
    return c.json(doc);
  });

  app.put('/me/data/:namespace/:key', requireAccount, async (c) => {
    const namespace = parseNamespace(param(c, 'namespace') ?? '');
    const key = parseKey(param(c, 'key') ?? '');
    const body = await readJson(c);
    if (!('value' in body)) throw new Invalid('invalid_request', 'value is required');
    let json: string;
    try {
      json = JSON.stringify(body['value']);
    } catch {
      throw new Invalid('invalid_request', 'value must be JSON');
    }
    if (json === undefined) throw new Invalid('invalid_request', 'value must be JSON');
    if (Buffer.byteLength(json, 'utf8') > MAX_DATA_VALUE_BYTES) {
      return fail(c, 413, 'payload_too_large', `value must be at most ${MAX_DATA_VALUE_BYTES} bytes of JSON`);
    }
    const rawVersion = body['ifVersion'];
    let ifVersion: number | undefined;
    if (rawVersion !== undefined && rawVersion !== null) {
      if (!isInt(rawVersion) || rawVersion < 0) throw new Invalid('invalid_request', 'ifVersion must be a non-negative integer');
      ifVersion = rawVersion;
    }
    const result = store.putData(c.get('user').id, namespace, key, json, now(), ifVersion);
    if (result.status === 'too_large') {
      return fail(c, 413, 'payload_too_large', `value must be at most ${MAX_DATA_VALUE_BYTES} bytes of JSON`);
    }
    if (result.status === 'quota') return fail(c, 409, 'quota', 'data quota exceeded');
    if (result.status === 'conflict') {
      return c.json({ error: { code: 'conflict', message: 'document version does not match', current: result.current } } satisfies ErrorBody, 412);
    }
    return c.json(result.doc);
  });

  app.delete('/me/data/:namespace/:key', requireAccount, (c) => {
    const namespace = parseNamespace(param(c, 'namespace') ?? '');
    const key = parseKey(param(c, 'key') ?? '');
    if (!store.deleteData(c.get('user').id, namespace, key)) return fail(c, 404, 'not_found', 'no such document');
    return c.body(null, 204);
  });

  // Admin: users and the OIDC allowlist

  app.get('/admin/users', requireAccount, requireAdmin, (c) =>
    c.json({
      users: store.listUsers().map((user) => ({
        ...publicUser(user),
        createdAt: user.createdAt,
        lastSeenAt: user.lastSeenAt,
      })),
      allowedEmails: store.listAllowedEmails(),
    }),
  );

  app.post('/admin/allowed-emails', requireAccount, requireAdmin, async (c) => {
    const body = await readJson(c);
    const email = normalizeEmail(requireString(body, 'email', 320));
    const role = (body['role'] as UserRole | undefined) ?? 'member';
    if (!USER_ROLES.includes(role)) throw new Invalid('invalid_request', 'role must be "admin" or "member"');
    auth.addAllowed(email, role);
    return c.json(store.getAllowedEmail(email), 201);
  });

  app.delete('/admin/allowed-emails/:email', requireAccount, requireAdmin, (c) => {
    if (!auth.removeAllowed(param(c, 'email'))) return fail(c, 404, 'not_found', 'email not on the allowlist');
    return c.body(null, 204);
  });

  // Browser page: minimal account page for creating and revoking personal access tokens.

  app.get('/', (c) => {
    const session = auth.authenticateSession(getCookie(c, SESSION_COOKIE));
    if (!session) {
      if (!auth.oidcEnabled) {
        return c.html(html`<!doctype html><html lang="en"><meta charset="utf-8"><title>Sugar</title><body><h1>Sugar</h1><p>OIDC sign-in is not configured. Use your bearer token with the API.</p></body></html>`);
      }
      return c.redirect('/auth/login');
    }
    const tokens = store.listTokens(session.user.id);
    return c.html(accountPage(session.user, session.csrf, tokens, auth.oidcEnabled));
  });

  app.post('/account/tokens', requireAccount, async (c) => {
    if (c.get('authKind') !== 'session') return fail(c, 403, 'forbidden', 'use the API to create tokens with a bearer token');
    const form = await c.req.parseBody();
    const name = typeof form['name'] === 'string' ? form['name'].trim() : '';
    if (!name || name.length > MAX_TOKEN_NAME) return fail(c, 400, 'invalid_request', `name must be 1–${MAX_TOKEN_NAME} characters`);
    const minted = mintToken(c.get('user').id, name, null);
    return c.html(accountPage(c.get('user'), c.get('csrf') ?? '', store.listTokens(c.get('user').id), auth.oidcEnabled, minted.token));
  });

  app.post('/account/account-id', requireAccount, async (c) => {
    if (c.get('authKind') !== 'session') return fail(c, 403, 'forbidden', 'use the API to set the account ID with a bearer token');
    const form = await c.req.parseBody();
    const raw = typeof form['accountId'] === 'string' ? form['accountId'].trim() : '';
    let accountId: string | null;
    try {
      accountId = raw === '' ? null : parseUserAccountId(raw);
    } catch (error) {
      if (!(error instanceof Invalid)) throw error;
      const user = c.get('user');
      return c.html(accountPage(user, c.get('csrf') ?? '', store.listTokens(user.id), auth.oidcEnabled, undefined, error.message), 400);
    }
    store.setUserAccountId(c.get('user').id, accountId);
    return c.redirect('/');
  });

  app.post('/account/tokens/:id/delete', requireAccount, (c) => {
    if (c.get('authKind') !== 'session') return fail(c, 403, 'forbidden', 'use the API to revoke tokens with a bearer token');
    store.revokeToken(c.get('user').id, param(c, 'id'), now());
    return c.redirect('/');
  });

  // Data API: sensors, leases, readings (scoped to the bearer token's user)

  app.get('/sensors', requireBearer, (c) => c.json({ sensors: store.listSensors(c.get('user').id) }));

  app.post('/sensors', requireBearer, async (c) => {
    const sensor = store.createSensor(c.get('user').id, parseNewSensor(await readJson(c)));
    if (!sensor) return fail(c, 409, 'exists', 'a sensor with this serial already exists');
    return c.json(sensor, 201);
  });

  app.get('/sensors/:serial', requireBearer, (c) => {
    const sensor = store.getSensor(c.get('user').id, param(c, 'serial'));
    if (!sensor) return fail(c, 404, 'not_found', 'sensor not found');
    return c.json(sensor);
  });

  app.patch('/sensors/:serial', requireBearer, async (c) => {
    const serial = param(c, 'serial');
    const patch = parseSensorPatch(await readJson(c));
    const sensor = store.patchSensor(c.get('user').id, serial, patch);
    if (!sensor) return fail(c, 404, 'not_found', 'sensor not found');
    return c.json(sensor);
  });

  app.delete('/sensors/:serial', requireBearer, (c) => {
    const serial = param(c, 'serial');
    if (!store.endSensor(c.get('user').id, serial)) return fail(c, 404, 'not_found', 'sensor not found');
    return c.body(null, 204);
  });

  app.get('/sensors/:serial/lease', requireBearer, (c) => {
    const serial = param(c, 'serial');
    if (!store.getSensor(c.get('user').id, serial)) return fail(c, 404, 'not_found', 'sensor not found');
    return c.json({ lease: store.getLease(serial, now()) });
  });

  app.post('/sensors/:serial/lease', requireBearer, async (c) => {
    const serial = param(c, 'serial');
    const sensor = store.getSensor(c.get('user').id, serial);
    if (!sensor) return fail(c, 404, 'not_found', 'sensor not found');
    if (sensor.state === 'ended') return fail(c, 409, 'ended', 'sensor has ended');
    const body = await readJson(c);
    const deviceId = requireString(body, 'deviceId', MAX_DEVICE_ID);
    const rawName = body['deviceName'];
    if (rawName !== undefined && rawName !== null && typeof rawName !== 'string') {
      throw new Invalid('invalid_request', 'deviceName must be a string');
    }
    if (typeof rawName === 'string' && rawName.length > MAX_DEVICE_NAME) {
      throw new Invalid('invalid_request', `deviceName must be at most ${MAX_DEVICE_NAME} characters`);
    }
    const deviceName = typeof rawName === 'string' ? rawName : null;
    const rawTtl = body['ttlSeconds'];
    let ttlSeconds = DEFAULT_LEASE_TTL_SECONDS;
    if (rawTtl !== undefined && rawTtl !== null) {
      if (!isInt(rawTtl) || rawTtl <= 0 || rawTtl > MAX_LEASE_TTL_SECONDS) {
        throw new Invalid('invalid_request', `ttlSeconds must be an integer between 1 and ${MAX_LEASE_TTL_SECONDS}`);
      }
      ttlSeconds = rawTtl;
    }
    const currentTime = now();
    const result = store.acquireLease(serial, deviceId, deviceName, ttlSeconds, currentTime);
    if (result.deviceId !== deviceId || result.grantedAt !== currentTime) {
      return fail(c, 409, 'leased', 'sensor is leased by another device', { holder: result });
    }
    return c.json(result);
  });

  app.delete('/sensors/:serial/lease', requireBearer, async (c) => {
    const serial = param(c, 'serial');
    if (!store.getSensor(c.get('user').id, serial)) return fail(c, 404, 'not_found', 'sensor not found');
    const body = await readJson(c);
    const deviceId = requireString(body, 'deviceId', MAX_DEVICE_ID);
    store.releaseLease(serial, deviceId);
    return c.body(null, 204);
  });

  app.post('/readings', requireBearer, async (c) => {
    const userId = c.get('user').id;
    const body = await readJson(c);
    const raw = body['readings'];
    if (!Array.isArray(raw)) throw new Invalid('invalid_request', 'readings must be an array');
    if (raw.length > MAX_LIMIT) throw new Invalid('invalid_request', `at most ${MAX_LIMIT} readings per request`);
    const inputs = raw.map((item, index) => parseReading(item, index));
    const sensors = new Map<string, Sensor | null>();
    const readings: Reading[] = [];
    for (const input of inputs) {
      if (!sensors.has(input.sensorSerial)) sensors.set(input.sensorSerial, store.getSensor(userId, input.sensorSerial));
      const sensor = sensors.get(input.sensorSerial);
      if (!sensor) throw new Invalid('unknown_sensor', `unknown sensor ${input.sensorSerial}`);
      if (sensor.state === 'ended') return fail(c, 409, 'ended', 'sensor has ended');
      const measuredAt = sensor.activationTime + 60 * input.lifeCount;
      if (measuredAt > MAX_TIMESTAMP) throw new Invalid('invalid_request', 'reading time is out of range');
      if (input.measuredAt !== null && input.measuredAt !== measuredAt) {
        throw new Invalid('invalid_request', 'measuredAt must equal activationTime + 60 * lifeCount');
      }
      readings.push({
        sensorSerial: input.sensorSerial,
        valueMgdl: input.valueMgdl,
        measuredAt,
        kind: input.kind,
        lifeCount: input.lifeCount,
        quality: input.quality ?? null,
      });
    }
    const inserted = store.ingest(userId, readings, now());
    await exporter.drain();
    return c.json({ accepted: inserted.length, duplicates: readings.length - inserted.length });
  });

  app.get('/readings', requireBearer, (c) => {
    const query = c.req.query();
    const sensor = query['sensor'];
    const from = query['from'] === undefined ? undefined : parseIntegerParam(query['from'], 'from');
    const to = query['to'] === undefined ? undefined : parseIntegerParam(query['to'], 'to');
    let limit = DEFAULT_LIMIT;
    if (query['limit'] !== undefined) {
      const requested = parseIntegerParam(query['limit'], 'limit');
      if (requested <= 0) throw new Invalid('invalid_request', 'limit must be positive');
      limit = Math.min(requested, MAX_LIMIT);
    }
    const readings = store.queryReadings(c.get('user').id, { sensor, from, to, limit });
    return c.json({ readings });
  });

  app.get('/readings/latest', requireBearer, (c) => {
    const sensor = c.req.query('sensor');
    if (!sensor) throw new Invalid('invalid_request', 'sensor is required');
    return c.json({ reading: store.latestRealtime(c.get('user').id, sensor) });
  });

  app.get('/readings/summary', requireBearer, (c) => {
    const userId = c.get('user').id;
    const sensor = c.req.query('sensor');
    if (!sensor) throw new Invalid('invalid_request', 'sensor is required');
    const windowName = c.req.query('window') ?? DEFAULT_WINDOW;
    const seconds = WINDOWS[windowName];
    if (seconds === undefined) throw new Invalid('invalid_request', `window must be one of ${Object.keys(WINDOWS).join(', ')}`);
    const kind = c.req.query('kind');
    if (kind !== undefined && !READING_KINDS.includes(kind as ReadingKind)) {
      throw new Invalid('invalid_request', `kind must be one of ${READING_KINDS.join(', ')}`);
    }
    // The window ends at the newer of the server clock and the sensor's newest reading.
    const latest = store.latestMeasuredAt(userId, sensor);
    const end = Math.max(now(), latest ?? 0);
    return c.json(store.summary(userId, { sensor, from: end - seconds, kind: kind as ReadingKind | undefined }));
  });

  return app;
}

function parseNamespace(value: string): string {
  if (!NAMESPACE_PATTERN.test(value)) throw new Invalid('invalid_request', 'namespace must match [A-Za-z0-9._-]{1,64}');
  return value;
}

function parseKey(value: string): string {
  if (!KEY_PATTERN.test(value)) throw new Invalid('invalid_request', 'key must match [A-Za-z0-9._:-]{1,128}');
  return value;
}

function accountPage(
  user: User,
  csrf: string,
  tokens: Array<{ id: string; name: string; createdAt: number; lastUsedAt: number | null; expiresAt: number | null }>,
  oidcEnabled: boolean,
  freshToken?: string,
  accountIdError?: string,
): string {
  const fmt = (value: number | null) => (value === null ? '—' : new Date(value * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC');
  const rows = tokens
    .map(
      (token) => `<tr><td>${escapeHtml(token.name)}</td><td>${fmt(token.createdAt)}</td><td>${fmt(token.lastUsedAt)}</td><td>${fmt(token.expiresAt)}</td><td><form method="post" action="/account/tokens/${escapeHtml(token.id)}/delete"><button type="submit">Revoke</button></form></td></tr>`,
    )
    .join('');
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sugar</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 48rem; margin: 2rem auto; padding: 0 1rem; }
  table { border-collapse: collapse; width: 100%; } td, th { text-align: left; padding: 0.25rem 0.5rem; border-bottom: 1px solid #ddd; }
  code, .token { background: #f3f3f3; padding: 0.1rem 0.3rem; word-break: break-all; }
  form { display: inline; } input, button { font: inherit; }
</style>
<body>
<h1>Sugar</h1>
<p>Signed in as <strong>${escapeHtml(user.email || user.name || user.id)}</strong> (${escapeHtml(user.role)}).${oidcEnabled ? ` <form method="post" action="/auth/logout"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><button type="submit">Sign out</button></form>` : ''}</p>
<p>Not a medical device. Readings are a personal export and must not be used for treatment decisions.</p>
<h2>Personal access tokens</h2>
<p>Tokens are the bearer credential the iOS app sends as <code>Authorization: Bearer &lt;token&gt;</code>. They are shown once when created.</p>
${freshToken ? `<p>New token (copy it now): <span class="token"><code>${escapeHtml(freshToken)}</code></span></p>` : ''}
<table>
<thead><tr><th>Name</th><th>Created</th><th>Last used</th><th>Expires</th><th></th></tr></thead>
<tbody>${rows || '<tr><td colspan="5">No active tokens.</td></tr>'}</tbody>
</table>
<form method="post" action="/account/tokens">
  <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
  <label>New token name <input name="name" maxlength="100" required></label>
  <button type="submit">Create token</button>
</form>
<h2>Sensor account ID</h2>
<p>Your Lingo account ID (the dashed UUID from the app's debug screen). Sugar uses it to derive the receiver ID for NFC pairing and takeover. Leave it empty to clear it.</p>
${accountIdError ? `<p role="alert">${escapeHtml(accountIdError)}</p>` : ''}
<form method="post" action="/account/account-id">
  <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
  <label>Lingo account ID <input name="accountId" maxlength="${MAX_USER_ACCOUNT_ID}" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" value="${escapeHtml(user.accountId ?? '')}"></label>
  <button type="submit">Save</button>
</form>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
