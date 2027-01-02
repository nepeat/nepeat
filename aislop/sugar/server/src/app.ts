import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { metricsExporter, metricsWriter, type Exporter, type MetricsWriter } from './metrics.js';
import type { Lease, NewSensor, Reading, ReadingKind, Sensor, SensorPatch, SensorState, Store } from './store.js';

interface ReadingInput {
  sensorSerial: string;
  valueMgdl: number;
  kind: ReadingKind;
  lifeCount: number;
  measuredAt: number | null;
  quality: number | null;
}

export const VERSION = '0.1.0';

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_LIFE_COUNT = 1_000_000;
export const MIN_TIMESTAMP = 946_684_800;
export const MAX_TIMESTAMP = 4_102_444_800;
export const MIN_VALUE_MGDL = 1;
export const MAX_VALUE_MGDL = 2000;
export const MAX_QUALITY = 65_535;
const MAX_SERIAL = 128;
const MAX_ACCOUNT_ID = 128;
const MAX_LABEL = 200;
const MAX_DEVICE_ID = 128;
const MAX_DEVICE_NAME = 200;

export interface AppOptions {
  store: Store;
  token: string;
  metrics?: MetricsWriter;
  exporter?: Exporter;
  now?: () => number;
  version?: string;
}

const READING_KINDS: readonly ReadingKind[] = ['realtime', 'historic', 'clinical'];
const SENSOR_STATES: readonly SensorState[] = ['active', 'ended'];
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

type ErrorStatus = 400 | 401 | 404 | 409 | 413 | 500;
type ErrorBody = { error: { code: string; message: string; holder?: Lease } };

const fail = (c: Context, status: ErrorStatus, code: string, message: string, extra?: { holder: Lease }) =>
  c.json({ error: { code, message, ...extra } } satisfies ErrorBody, status);

const digest = (value: string) => createHash('sha256').update(value).digest();

function bearerMatches(header: string | undefined, token: string): boolean {
  if (!header) return false;
  const match = /^bearer[ \t]+(.+)$/i.exec(header.trim());
  if (!match) return false;
  return timingSafeEqual(digest(match[1]!), digest(token));
}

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

export function createApp(options: AppOptions) {
  const { store, token } = options;
  const metrics = options.metrics ?? metricsWriter({ url: process.env['VM_URL'] });
  const exporter = options.exporter ?? metricsExporter(store, metrics);
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const version = options.version ?? VERSION;
  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof Invalid) return fail(c, 400, error.code, error.message);
    console.error('unhandled error:', error instanceof Error ? error.message : String(error));
    return fail(c, 500, 'internal_error', 'internal server error');
  });

  app.use('*', async (c, next) => {
    if (c.req.path === '/healthz') return next();
    if (!bearerMatches(c.req.header('authorization'), token)) {
      return fail(c, 401, 'unauthorized', 'missing or invalid bearer token');
    }
    return next();
  });

  app.use(
    '*',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => fail(c, 413, 'payload_too_large', `request body must be at most ${MAX_BODY_BYTES} bytes`),
    }),
  );

  app.notFound((c) => fail(c, 404, 'not_found', 'no such endpoint'));

  app.get('/healthz', (c) => c.json({ ok: true, version }));

  app.get('/sensors', (c) => c.json({ sensors: store.listSensors() }));

  app.post('/sensors', async (c) => {
    const sensor = store.createSensor(parseNewSensor(await readJson(c)));
    if (!sensor) return fail(c, 409, 'exists', 'a sensor with this serial already exists');
    return c.json(sensor, 201);
  });

  app.get('/sensors/:serial', (c) => {
    const sensor = store.getSensor(c.req.param('serial'));
    if (!sensor) return fail(c, 404, 'not_found', 'sensor not found');
    return c.json(sensor);
  });

  app.patch('/sensors/:serial', async (c) => {
    const serial = c.req.param('serial');
    const patch = parseSensorPatch(await readJson(c));
    const sensor = store.patchSensor(serial, patch);
    if (!sensor) return fail(c, 404, 'not_found', 'sensor not found');
    return c.json(sensor);
  });

  app.delete('/sensors/:serial', (c) => {
    const serial = c.req.param('serial');
    if (!store.endSensor(serial)) return fail(c, 404, 'not_found', 'sensor not found');
    return c.body(null, 204);
  });

  app.get('/sensors/:serial/lease', (c) => {
    const serial = c.req.param('serial');
    if (!store.getSensor(serial)) return fail(c, 404, 'not_found', 'sensor not found');
    return c.json({ lease: store.getLease(serial, now()) });
  });

  app.post('/sensors/:serial/lease', async (c) => {
    const serial = c.req.param('serial');
    const sensor = store.getSensor(serial);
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

  app.delete('/sensors/:serial/lease', async (c) => {
    const serial = c.req.param('serial');
    if (!store.getSensor(serial)) return fail(c, 404, 'not_found', 'sensor not found');
    const body = await readJson(c);
    const deviceId = requireString(body, 'deviceId', MAX_DEVICE_ID);
    store.releaseLease(serial, deviceId);
    return c.body(null, 204);
  });

  app.post('/readings', async (c) => {
    const body = await readJson(c);
    const raw = body['readings'];
    if (!Array.isArray(raw)) throw new Invalid('invalid_request', 'readings must be an array');
    if (raw.length > MAX_LIMIT) throw new Invalid('invalid_request', `at most ${MAX_LIMIT} readings per request`);
    const inputs = raw.map((item, index) => parseReading(item, index));
    const sensors = new Map<string, Sensor | null>();
    const readings: Reading[] = [];
    for (const input of inputs) {
      if (!sensors.has(input.sensorSerial)) sensors.set(input.sensorSerial, store.getSensor(input.sensorSerial));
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
    const inserted = store.ingest(readings, now());
    await exporter.drain();
    return c.json({ accepted: inserted.length, duplicates: readings.length - inserted.length });
  });

  app.get('/readings', (c) => {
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
    const readings = store.queryReadings({ sensor, from, to, limit });
    return c.json({ readings });
  });

  app.get('/readings/latest', (c) => {
    const sensor = c.req.query('sensor');
    if (!sensor) throw new Invalid('invalid_request', 'sensor is required');
    return c.json({ reading: store.latestRealtime(sensor) });
  });

  app.get('/readings/summary', (c) => {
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
    const latest = store.latestMeasuredAt(sensor);
    const end = Math.max(now(), latest ?? 0);
    return c.json(store.summary({ sensor, from: end - seconds, kind: kind as ReadingKind | undefined }));
  });

  return app;
}
