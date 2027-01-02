import { timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { metricsWriter, type MetricsWriter } from './metrics.js';
import type { Lease, NewSensor, Reading, ReadingInput, ReadingKind, Sensor, SensorPatch, SensorState, Store } from './store.js';

export const VERSION = '0.1.0';

export interface AppOptions {
  store: Store;
  token: string;
  metrics?: MetricsWriter;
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

/** First 4 ASCII bytes of the user's ID read big-endian as uint32. */
export function deriveReceiverId(lingoId: string): number | null {
  if (lingoId.length < 4) return null;
  for (let i = 0; i < 4; i += 1) {
    const code = lingoId.charCodeAt(i);
    if (code > 0x7f) return null;
  }
  return lingoId.charCodeAt(0) * 0x1000000 + lingoId.charCodeAt(1) * 0x10000 + lingoId.charCodeAt(2) * 0x100 + lingoId.charCodeAt(3);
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

function requireString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string' || value.length === 0) throw new Invalid('invalid_request', `${field} must be a non-empty string`);
  return value;
}

function optionalLabel(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new Invalid('invalid_request', 'label must be a string or null');
  return value;
}

function parseNewSensor(body: Record<string, unknown>): NewSensor {
  const serial = requireString(body, 'serial');
  if (serial.trim().length === 0) throw new Invalid('invalid_request', 'serial must be non-empty');
  const lingoId = requireString(body, 'lingoId');
  const receiverId = deriveReceiverId(lingoId);
  if (receiverId === null) throw new Invalid('invalid_request', 'lingoId must be at least 4 ASCII characters');
  const kAuth = requireString(body, 'kAuth');
  if (!HEX32.test(kAuth)) throw new Invalid('invalid_request', 'kAuth must be 32 hex characters');
  const blePin = requireString(body, 'blePin');
  if (!HEX8.test(blePin)) throw new Invalid('invalid_request', 'blePin must be 8 hex characters');
  const activationTime = body['activationTime'];
  if (!isInt(activationTime) || activationTime < 0) throw new Invalid('invalid_request', 'activationTime must be a non-negative integer');
  const label = optionalLabel(body['label']);
  return { serial, lingoId, receiverId, kAuth, blePin, activationTime, label: label ?? null };
}

function parseSensorPatch(body: Record<string, unknown>): SensorPatch {
  const patch: SensorPatch = {};
  const label = optionalLabel(body['label']);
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
    patch.kAuth = kAuth;
  }
  const blePin = body['blePin'];
  if (blePin !== undefined) {
    if (typeof blePin !== 'string' || !HEX8.test(blePin)) throw new Invalid('invalid_request', 'blePin must be 8 hex characters');
    patch.blePin = blePin;
  }
  if (Object.keys(patch).length === 0) throw new Invalid('invalid_request', 'nothing to change');
  return patch;
}

function parseReading(raw: unknown, index: number): ReadingInput {
  const at = `readings[${index}]`;
  if (!isRecord(raw)) throw new Invalid('invalid_request', `${at} must be an object`);
  const sensorSerial = raw['sensorSerial'];
  if (typeof sensorSerial !== 'string' || sensorSerial.length === 0) {
    throw new Invalid('invalid_request', `${at}.sensorSerial must be a non-empty string`);
  }
  const valueMgdl = raw['valueMgdl'];
  if (typeof valueMgdl !== 'number' || !Number.isFinite(valueMgdl) || valueMgdl <= 0) {
    throw new Invalid('invalid_request', `${at}.valueMgdl must be a positive number`);
  }
  const kind = raw['kind'];
  if (typeof kind !== 'string' || !READING_KINDS.includes(kind as ReadingKind)) {
    throw new Invalid('invalid_request', `${at}.kind must be one of ${READING_KINDS.join(', ')}`);
  }
  const lifeCount = raw['lifeCount'];
  if (!isInt(lifeCount) || lifeCount < 0) throw new Invalid('invalid_request', `${at}.lifeCount must be a non-negative integer`);
  const measuredAt = raw['measuredAt'];
  if (measuredAt !== undefined && measuredAt !== null && (!isInt(measuredAt) || measuredAt < 0)) {
    throw new Invalid('invalid_request', `${at}.measuredAt must be a non-negative integer`);
  }
  const quality = raw['quality'];
  if (quality !== undefined && quality !== null && !isInt(quality)) {
    throw new Invalid('invalid_request', `${at}.quality must be an integer`);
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

type ErrorBody = { error: { code: string; message: string; holder?: Lease } };

const fail = (c: Context, status: 400 | 401 | 404 | 409 | 500, code: string, message: string, extra?: { holder: Lease }) =>
  c.json({ error: { code, message, ...extra } } satisfies ErrorBody, status);

function bearerMatches(header: string | undefined, token: string): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice('Bearer '.length));
  const expected = Buffer.from(token);
  if (given.length !== expected.length) return false;
  return timingSafeEqual(given, expected);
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
    return c.json({ lease: store.getLease(serial) });
  });

  app.post('/sensors/:serial/lease', async (c) => {
    const serial = c.req.param('serial');
    if (!store.getSensor(serial)) return fail(c, 404, 'not_found', 'sensor not found');
    const body = await readJson(c);
    const deviceId = requireString(body, 'deviceId');
    const rawName = body['deviceName'];
    if (rawName !== undefined && rawName !== null && typeof rawName !== 'string') {
      throw new Invalid('invalid_request', 'deviceName must be a string');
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
    const deviceId = requireString(body, 'deviceId');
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
      const measuredAt = input.measuredAt ?? sensor.activationTime + 60 * input.lifeCount;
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
    await metrics.write(inserted);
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
    const to = now();
    return c.json(store.summary({ sensor, from: to - seconds, to }));
  });

  return app;
}
