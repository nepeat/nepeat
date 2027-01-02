import { describe, expect, it } from 'vitest';
import { deriveReceiverId, MAX_BODY_BYTES } from '../src/app.js';
import { post, SENSOR, testApp, TOKEN } from './helpers.js';

interface SensorBody {
  serial: string;
  accountId: string;
  receiverId: number;
  kAuth: string;
  blePin: string;
  activationTime: number;
  wearDurationDays: number;
  warmupMinutes: number;
  label: string | null;
  state: string;
  lastReadingAt: number | null;
}

describe('deriveReceiverId', () => {
  it('reads the first 4 ASCII bytes of accountId as a big-endian uint32', () => {
    expect(deriveReceiverId('a421')).toBe(0x61343231);
    expect(deriveReceiverId('a421')).toBe(1630810673);
    expect(deriveReceiverId('a421more')).toBe(0x61343231);
    expect(deriveReceiverId('ABCD')).toBe(0x41424344);
  });

  it('rejects short or non-ASCII ids', () => {
    expect(deriveReceiverId('abc')).toBeNull();
    expect(deriveReceiverId('')).toBeNull();
    expect(deriveReceiverId('é421')).toBeNull();
  });
});

describe('health and auth', () => {
  it('serves healthz without a token', async () => {
    const t = testApp();
    const response = await t.request('/healthz', { auth: null });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; version: string };
    expect(body.ok).toBe(true);
    expect(typeof body.version).toBe('string');
  });

  it('rejects missing and wrong tokens with the error shape', async () => {
    const t = testApp();
    for (const auth of [null, 'wrong', '']) {
      const response = await t.request('/sensors', { auth });
      expect(response.status).toBe(401);
      const body = (await response.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe('unauthorized');
      expect(typeof body.error.message).toBe('string');
    }
    expect((await t.request('/sensors')).status).toBe(200);
  });

  it('accepts the bearer scheme in any letter case', async () => {
    const t = testApp();
    for (const scheme of ['Bearer', 'bearer', 'BEARER']) {
      const response = await t.request('/sensors', { auth: null, headers: { authorization: `${scheme} ${TOKEN}` } });
      expect(response.status).toBe(200);
    }
    const basic = await t.request('/sensors', { auth: null, headers: { authorization: `Basic ${TOKEN}` } });
    expect(basic.status).toBe(401);
  });

  it('requires a token on every protected route', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    const routes: Array<[string, RequestInit]> = [
      ['/sensors', {}],
      ['/sensors', post(SENSOR)],
      ['/sensors/SERIAL-001', {}],
      ['/sensors/SERIAL-001', { method: 'PATCH', body: JSON.stringify({ label: 'x' }) }],
      ['/sensors/SERIAL-001', { method: 'DELETE' }],
      ['/sensors/SERIAL-001/lease', {}],
      ['/sensors/SERIAL-001/lease', post({ deviceId: 'phone-1' })],
      ['/sensors/SERIAL-001/lease', { method: 'DELETE', body: JSON.stringify({ deviceId: 'phone-1' }) }],
      ['/readings', post({ readings: [] })],
      ['/readings', {}],
      ['/readings/latest?sensor=SERIAL-001', {}],
      ['/readings/summary?sensor=SERIAL-001', {}],
      ['/unknown', {}],
    ];
    for (const [path, init] of routes) {
      const response = await t.request(path, { ...init, auth: null });
      expect(response.status, `${init.method ?? 'GET'} ${path}`).toBe(401);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('unauthorized');
    }
  });
});

describe('unknown routes', () => {
  it('returns the JSON error shape with 404', async () => {
    const t = testApp();
    const response = await t.request('/nope');
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('not_found');
    expect(typeof body.error.message).toBe('string');
    expect((await t.request('/healthz/extra', { auth: null })).status).toBe(401);
  });
});

describe('sensors', () => {
  it('creates a sensor, derives receiverId from accountId and applies defaults', async () => {
    const t = testApp();
    const response = await t.request('/sensors', post(SENSOR));
    expect(response.status).toBe(201);
    const sensor = (await response.json()) as SensorBody;
    expect(sensor).toEqual({
      serial: 'SERIAL-001',
      accountId: 'a421xyz',
      receiverId: 1630810673,
      kAuth: SENSOR.kAuth,
      blePin: SENSOR.blePin,
      activationTime: SENSOR.activationTime,
      wearDurationDays: 14,
      warmupMinutes: 60,
      label: null,
      state: 'active',
      lastReadingAt: null,
    });
  });

  it('stores hex keys in lowercase', async () => {
    const t = testApp();
    const created = await t.json<SensorBody>('/sensors', post({
      ...SENSOR,
      kAuth: 'AABBCCDDEEFF00112233445566778899',
      blePin: 'AABBCCDD',
    }));
    expect(created.kAuth).toBe('aabbccddeeff00112233445566778899');
    expect(created.blePin).toBe('aabbccdd');
    const patched = await t.json<SensorBody>('/sensors/SERIAL-001', {
      method: 'PATCH',
      body: JSON.stringify({ kAuth: 'FF'.repeat(16), blePin: 'A1B2C3D4' }),
    });
    expect(patched.kAuth).toBe('ff'.repeat(16));
    expect(patched.blePin).toBe('a1b2c3d4');
  });

  it('rejects a duplicate serial with 409', async () => {
    const t = testApp();
    expect((await t.request('/sensors', post(SENSOR))).status).toBe(201);
    const again = await t.request('/sensors', post({ ...SENSOR, label: 'other' }));
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe('exists');
  });

  it('validates every field and bounds its length', async () => {
    const t = testApp();
    const bad: Record<string, unknown>[] = [
      { ...SENSOR, serial: '' },
      { ...SENSOR, serial: 's'.repeat(129) },
      { ...SENSOR, serial: '   ' },
      { ...SENSOR, accountId: undefined },
      (() => { const { accountId: _removed, ...rest } = SENSOR; return { ...rest, sensorId: 'a421xyz' }; })(),
      { ...SENSOR, accountId: 'abc' },
      { ...SENSOR, accountId: 'aé12' },
      { ...SENSOR, accountId: 'a'.repeat(129) },
      { ...SENSOR, kAuth: '00'.repeat(15) },
      { ...SENSOR, kAuth: 'zz'.repeat(16) },
      { ...SENSOR, blePin: '010203' },
      { ...SENSOR, blePin: '0102030g' },
      { ...SENSOR, activationTime: 1.5 },
      { ...SENSOR, activationTime: '1700000000' },
      { ...SENSOR, activationTime: 0 },
      { ...SENSOR, activationTime: 4_102_444_801 },
      { ...SENSOR, activationTime: 9_007_199_254_740_991 },
      { ...SENSOR, label: 42 },
      { ...SENSOR, label: 'l'.repeat(201) },
    ];
    for (const body of bad) {
      const response = await t.request('/sensors', post(body));
      expect(response.status, JSON.stringify(body).slice(0, 80)).toBe(400);
      const parsed = (await response.json()) as { error: { code: string; message: string } };
      expect(parsed.error.code).toBe('invalid_request');
      expect(parsed.error.message.length).toBeGreaterThan(0);
    }
    const malformed = await t.request('/sensors', { method: 'POST', body: '{' });
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { error: { code: string } }).error.code).toBe('invalid_request');
  });

  it('lists sensors', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    await t.request('/sensors', post({ ...SENSOR, serial: 'SERIAL-002', accountId: 'b999' }));
    const body = await t.json<{ sensors: SensorBody[] }>('/sensors');
    expect(body.sensors.map((s) => s.serial).sort()).toEqual(['SERIAL-001', 'SERIAL-002']);
  });

  it('gets a sensor or 404', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    expect((await t.request('/sensors/SERIAL-001')).status).toBe(200);
    const missing = await t.request('/sensors/nope');
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('not_found');
  });

  it('patches label, state, kAuth and blePin', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    const label = await t.json<SensorBody>('/sensors/SERIAL-001', {
      method: 'PATCH',
      body: JSON.stringify({ label: 'left arm' }),
    });
    expect(label.label).toBe('left arm');
    expect(label.kAuth).toBe(SENSOR.kAuth);
    const keys = await t.json<SensorBody>('/sensors/SERIAL-001', {
      method: 'PATCH',
      body: JSON.stringify({ kAuth: 'ff'.repeat(16), blePin: 'aabbccdd', state: 'ended' }),
    });
    expect(keys.kAuth).toBe('ff'.repeat(16));
    expect(keys.blePin).toBe('aabbccdd');
    expect(keys.state).toBe('ended');
    const cleared = await t.json<SensorBody>('/sensors/SERIAL-001', {
      method: 'PATCH',
      body: JSON.stringify({ label: null }),
    });
    expect(cleared.label).toBeNull();
  });

  it('rejects bad patches and missing sensors', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    const patches = [
      {},
      { state: 'gone' },
      { blePin: 'xyz' },
      { label: 'l'.repeat(201) },
      { kAuth: 'abc' },
    ];
    for (const body of patches) {
      expect((await t.request('/sensors/SERIAL-001', { method: 'PATCH', body: JSON.stringify(body) })).status).toBe(400);
    }
    expect((await t.request('/sensors/nope', { method: 'PATCH', body: JSON.stringify({ label: 'x' }) })).status).toBe(404);
  });

  it('soft-deletes by ending the sensor, keeping readings and dropping its lease', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    await t.request('/sensors/SERIAL-001/lease', post({ deviceId: 'phone-1' }));
    await t.request('/readings', post({ readings: [reading(1, 100)] }));
    const response = await t.request('/sensors/SERIAL-001', { method: 'DELETE' });
    expect(response.status).toBe(204);
    const sensor = await t.json<SensorBody>('/sensors/SERIAL-001');
    expect(sensor.state).toBe('ended');
    expect(sensor.lastReadingAt).toBe(SENSOR.activationTime + 60);
    expect((await t.json<{ readings: unknown[] }>('/readings?sensor=SERIAL-001')).readings).toHaveLength(1);
    expect(await t.json('/sensors/SERIAL-001/lease')).toEqual({ lease: null });
    expect((await t.request('/sensors/SERIAL-001', { method: 'DELETE' })).status).toBe(204);
    expect((await t.request('/sensors/nope', { method: 'DELETE' })).status).toBe(404);
  });
});

describe('leases', () => {
  it('grants, reports, conflicts and releases', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    expect(await t.json('/sensors/SERIAL-001/lease')).toEqual({ lease: null });

    const granted = await t.json<{ deviceId: string; expiresAt: number; grantedAt: number }>(
      '/sensors/SERIAL-001/lease',
      post({ deviceId: 'phone-1', deviceName: 'Phone', ttlSeconds: 60 }),
    );
    expect(granted).toEqual({
      sensorSerial: 'SERIAL-001',
      deviceId: 'phone-1',
      deviceName: 'Phone',
      grantedAt: 1_800_000_000,
      expiresAt: 1_800_000_060,
    });
    expect(await t.json('/sensors/SERIAL-001/lease')).toEqual({ lease: granted });

    const conflict = await t.request('/sensors/SERIAL-001/lease', post({ deviceId: 'phone-2' }));
    expect(conflict.status).toBe(409);
    const body = (await conflict.json()) as { error: { code: string; holder: unknown } };
    expect(body.error.code).toBe('leased');
    expect(body.error.holder).toEqual(granted);

    const renewed = await t.json<{ grantedAt: number; expiresAt: number }>(
      '/sensors/SERIAL-001/lease',
      post({ deviceId: 'phone-1', ttlSeconds: 120 }),
    );
    expect(renewed.grantedAt).toBe(1_800_000_000);
    expect(renewed.expiresAt).toBe(1_800_000_120);

    const wrongRelease = await t.request('/sensors/SERIAL-001/lease', {
      method: 'DELETE',
      body: JSON.stringify({ deviceId: 'phone-2' }),
    });
    expect(wrongRelease.status).toBe(204);
    expect((await t.json<{ lease: unknown }>('/sensors/SERIAL-001/lease')).lease).not.toBeNull();

    const release = await t.request('/sensors/SERIAL-001/lease', {
      method: 'DELETE',
      body: JSON.stringify({ deviceId: 'phone-1' }),
    });
    expect(release.status).toBe(204);
    expect(await t.json('/sensors/SERIAL-001/lease')).toEqual({ lease: null });
  });

  it('returns null for an expired lease and lets another device take it', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    await t.request('/sensors/SERIAL-001/lease', post({ deviceId: 'phone-1', ttlSeconds: 30 }));
    t.setNow(1_800_000_029);
    expect(await t.json<{ lease: { deviceId: string } }>('/sensors/SERIAL-001/lease')).toMatchObject({ lease: { deviceId: 'phone-1' } });
    t.setNow(1_800_000_030);
    expect(await t.json('/sensors/SERIAL-001/lease')).toEqual({ lease: null });
    const taken = await t.json<{ deviceId: string; grantedAt: number; expiresAt: number }>(
      '/sensors/SERIAL-001/lease',
      post({ deviceId: 'phone-2', ttlSeconds: 10 }),
    );
    expect(taken.deviceId).toBe('phone-2');
    expect(taken.grantedAt).toBe(1_800_000_030);
    expect(taken.expiresAt).toBe(1_800_000_040);
  });

  it('rejects lease requests on an ended sensor with 409', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    await t.request('/sensors/SERIAL-001/lease', post({ deviceId: 'phone-1' }));
    await t.request('/sensors/SERIAL-001', { method: 'DELETE' });
    const response = await t.request('/sensors/SERIAL-001/lease', post({ deviceId: 'phone-1' }));
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('ended');
    expect(await t.json('/sensors/SERIAL-001/lease')).toEqual({ lease: null });
  });

  it('uses a default ttl and validates input', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    const lease = await t.json<{ expiresAt: number; deviceName: string | null }>(
      '/sensors/SERIAL-001/lease',
      post({ deviceId: 'phone-1' }),
    );
    expect(lease.expiresAt).toBe(1_800_000_120);
    expect(lease.deviceName).toBeNull();
    const bad = [
      {},
      { deviceId: '' },
      { deviceId: 'd'.repeat(129) },
      { deviceId: 'x', deviceName: 5 },
      { deviceId: 'x', deviceName: 'n'.repeat(201) },
      { deviceId: 'x', ttlSeconds: 0 },
      { deviceId: 'x', ttlSeconds: 1.5 },
      { deviceId: 'x', ttlSeconds: 3601 },
    ];
    for (const body of bad) {
      expect((await t.request('/sensors/SERIAL-001/lease', post(body))).status).toBe(400);
    }
    expect((await t.request('/sensors/nope/lease', post({ deviceId: 'x' }))).status).toBe(404);
    expect((await t.request('/sensors/nope/lease')).status).toBe(404);
    expect((await t.request('/sensors/nope/lease', { method: 'DELETE', body: JSON.stringify({ deviceId: 'x' }) })).status).toBe(404);
  });
});

function reading(lifeCount: number, valueMgdl: number, extra: Record<string, unknown> = {}) {
  return { sensorSerial: 'SERIAL-001', lifeCount, valueMgdl, kind: 'realtime', ...extra };
}

describe('readings', () => {
  it('ingests readings, fills measuredAt and counts duplicates', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    const first = await t.json<{ accepted: number; duplicates: number }>(
      '/readings',
      post({
        readings: [
          reading(1, 100),
          reading(2, 101, { kind: 'historic' }),
          reading(3, 102, { measuredAt: SENSOR.activationTime + 180 }),
          reading(4, 103, { quality: 1 }),
        ],
      }),
    );
    expect(first).toEqual({ accepted: 4, duplicates: 0 });
    const again = await t.json<{ accepted: number; duplicates: number }>(
      '/readings',
      post({
        readings: [reading(1, 999), reading(2, 101, { kind: 'historic' }), reading(5, 104)],
      }),
    );
    expect(again).toEqual({ accepted: 1, duplicates: 2 });

    const stored = await t.json<{ readings: Array<{ lifeCount: number; valueMgdl: number; measuredAt: number; quality: number | null }> }>(
      '/readings?sensor=SERIAL-001',
    );
    expect(stored.readings).toEqual([
      { sensorSerial: 'SERIAL-001', lifeCount: 1, valueMgdl: 100, measuredAt: SENSOR.activationTime + 60, kind: 'realtime', quality: null },
      { sensorSerial: 'SERIAL-001', lifeCount: 2, valueMgdl: 101, measuredAt: SENSOR.activationTime + 120, kind: 'historic', quality: null },
      { sensorSerial: 'SERIAL-001', lifeCount: 3, valueMgdl: 102, measuredAt: SENSOR.activationTime + 180, kind: 'realtime', quality: null },
      { sensorSerial: 'SERIAL-001', lifeCount: 4, valueMgdl: 103, measuredAt: SENSOR.activationTime + 240, kind: 'realtime', quality: 1 },
      { sensorSerial: 'SERIAL-001', lifeCount: 5, valueMgdl: 104, measuredAt: SENSOR.activationTime + 300, kind: 'realtime', quality: null },
    ]);
    expect(t.sent).toEqual([
      'SERIAL-001:1700000060:100:realtime',
      'SERIAL-001:1700000120:101:historic',
      'SERIAL-001:1700000180:102:realtime',
      'SERIAL-001:1700000240:103:realtime',
      'SERIAL-001:1700000300:104:realtime',
    ]);
  });

  it('rejects a measuredAt that disagrees with activationTime + 60 * lifeCount', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    for (const measuredAt of [5, SENSOR.activationTime + 61, SENSOR.activationTime + 60 + 1]) {
      const response = await t.request('/readings', post({ readings: [reading(1, 100, { measuredAt })] }));
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('invalid_request');
    }
    const matching = await t.request('/readings', post({
      readings: [reading(1, 100, { measuredAt: SENSOR.activationTime + 60 })],
    }));
    expect(matching.status).toBe(200);
  });

  it('bounds lifeCount, timestamps, values and quality', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    const bad: Record<string, unknown>[] = [
      reading(1, 100, { lifeCount: 1_000_001 }),
      reading(1, 100, { lifeCount: 9_007_199_254_740_991 }),
      reading(1, 100, { lifeCount: 71_400_000 }),
      reading(1, 100, { lifeCount: 1.5 }),
      reading(1, 100, { measuredAt: 5 }),
      reading(1, 100, { measuredAt: 4_102_444_801 }),
      reading(1, 100, { measuredAt: 9_007_199_254_740_991 }),
      reading(1, 1e300),
      reading(1, 0),
      reading(1, -5),
      reading(1, 2000.5),
      reading(1, 100, { quality: -1 }),
      reading(1, 100, { quality: 65_536 }),
      reading(1, 100, { quality: 1.5 }),
      reading(1, 100, { kind: 'other' }),
      reading(1, 100, { lifeCount: -1 }),
      reading(1, 100, { sensorSerial: '' }),
      reading(1, 100, { sensorSerial: 's'.repeat(129) }),
    ];
    for (const item of bad) {
      const response = await t.request('/readings', post({ readings: [item] }));
      expect(response.status, JSON.stringify(item)).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('invalid_request');
    }
    const tooMany = Array.from({ length: 10_001 }, (_, i) => reading(i, 100));
    expect((await t.request('/readings', post({ readings: tooMany }))).status).toBe(400);
    expect((await t.json<{ readings: unknown[] }>('/readings')).readings).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
  });

  it('rejects bodies larger than the limit with the JSON error shape', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    const huge = JSON.stringify({ readings: [reading(1, 100, { quality: 0 })], pad: 'x'.repeat(MAX_BODY_BYTES) });
    const response = await t.request('/readings', { method: 'POST', body: huge });
    expect(response.status).toBe(413);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('payload_too_large');
  });

  it('treats the same lifeCount with different kinds as separate readings', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    const result = await t.json<{ accepted: number; duplicates: number }>(
      '/readings',
      post({ readings: [reading(7, 100), reading(7, 100, { kind: 'clinical' }), reading(7, 100, { kind: 'historic' })] }),
    );
    expect(result).toEqual({ accepted: 3, duplicates: 0 });
  });

  it('rejects unknown sensors and malformed readings without storing any', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    const unknown = await t.request('/readings', post({ readings: [reading(1, 100), reading(2, 100, { sensorSerial: 'ghost' })] }));
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: { code: string } }).error.code).toBe('unknown_sensor');
    const bad: unknown[] = ['nope', [reading(1, 100), reading(2, 0)], [{ ...reading(1, 100), kind: 'other' }], [null]];
    for (const readings of bad) {
      const response = await t.request('/readings', post({ readings }));
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('invalid_request');
    }
    expect((await t.json<{ readings: unknown[] }>('/readings')).readings).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
  });

  it('rejects readings for an ended sensor with 409 and stores none', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    await t.request('/sensors/SERIAL-001', { method: 'DELETE' });
    const response = await t.request('/readings', post({ readings: [reading(1, 100)] }));
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('ended');
    expect((await t.json<{ readings: unknown[] }>('/readings')).readings).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
  });

  it('orders by measuredAt and filters by sensor, from, to and limit', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    await t.request('/sensors', post({ ...SENSOR, serial: 'SERIAL-002', accountId: 'b123' }));
    await t.request('/readings', post({
      readings: [
        reading(30, 130),
        reading(10, 110),
        reading(20, 120),
        reading(5, 105, { sensorSerial: 'SERIAL-002' }),
      ],
    }));
    const all = await t.json<{ readings: Array<{ lifeCount: number }> }>('/readings?sensor=SERIAL-001');
    expect(all.readings.map((r) => r.lifeCount)).toEqual([10, 20, 30]);

    const both = await t.json<{ readings: unknown[] }>('/readings');
    expect(both.readings).toHaveLength(4);

    const from = await t.json<{ readings: Array<{ lifeCount: number }> }>(`/readings?sensor=SERIAL-001&from=${SENSOR.activationTime + 600}`);
    expect(from.readings.map((r) => r.lifeCount)).toEqual([10, 20, 30]);

    const to = await t.json<{ readings: Array<{ lifeCount: number }> }>(`/readings?sensor=SERIAL-001&to=${SENSOR.activationTime + 1200}`);
    expect(to.readings.map((r) => r.lifeCount)).toEqual([10, 20]);

    const between = await t.json<{ readings: Array<{ lifeCount: number }> }>(
      `/readings?sensor=SERIAL-001&from=${SENSOR.activationTime + 600}&to=${SENSOR.activationTime + 1200}`,
    );
    expect(between.readings.map((r) => r.lifeCount)).toEqual([10, 20]);

    const limited = await t.json<{ readings: Array<{ lifeCount: number }> }>('/readings?sensor=SERIAL-001&limit=2');
    expect(limited.readings.map((r) => r.lifeCount)).toEqual([10, 20]);

    const capped = await t.json<{ readings: Array<{ lifeCount: number }> }>('/readings?limit=99999');
    expect(capped.readings).toHaveLength(4);

    expect((await t.request('/readings?limit=0')).status).toBe(400);
    expect((await t.request('/readings?from=abc')).status).toBe(400);
  });

  it('returns the newest realtime reading as latest', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    expect(await t.json('/readings/latest?sensor=SERIAL-001')).toEqual({ reading: null });
    await t.request('/readings', post({
      readings: [
        reading(1, 100),
        reading(3, 130),
        reading(2, 120),
        reading(9, 999, { kind: 'historic' }),
        reading(8, 888, { kind: 'clinical' }),
      ],
    }));
    const latest = await t.json<{ reading: { lifeCount: number; valueMgdl: number } }>('/readings/latest?sensor=SERIAL-001');
    expect(latest.reading.lifeCount).toBe(3);
    expect(latest.reading.valueMgdl).toBe(130);
    expect(await t.json('/readings/latest?sensor=other')).toEqual({ reading: null });
    expect((await t.request('/readings/latest')).status).toBe(400);
  });

  it('summarises a window, optionally by kind, including readings ahead of the server clock', async () => {
    const base = SENSOR.activationTime;
    const now = base + 10 * 3600;
    const t = testApp({ now });
    await t.request('/sensors', post(SENSOR));
    const lifeAt = (at: number) => (at - base) / 60;
    await t.request('/readings', post({
      readings: [
        reading(lifeAt(now - 3 * 3600), 100),
        reading(lifeAt(now - 2 * 3600), 120),
        reading(lifeAt(now - 3600), 140),
        reading(lifeAt(now - 120), 160),
        reading(lifeAt(now - 60), 180, { kind: 'historic' }),
        reading(lifeAt(now + 600), 200),
      ],
    }));
    const summary = await t.json<{
      min: number; max: number; avg: number; count: number; firstAt: number; lastAt: number; readings: unknown[];
    }>('/readings/summary?sensor=SERIAL-001&window=1h');
    expect(summary.count).toBe(3);
    expect(summary.min).toBe(160);
    expect(summary.max).toBe(200);
    expect(summary.avg).toBe(180);
    expect(summary.firstAt).toBe(now - 120);
    expect(summary.lastAt).toBe(now + 600);
    expect(summary.readings).toHaveLength(3);

    const realtimeOnly = await t.json<{ min: number; max: number; count: number }>(
      '/readings/summary?sensor=SERIAL-001&window=1h&kind=realtime',
    );
    expect(realtimeOnly.count).toBe(2);
    expect(realtimeOnly.max).toBe(200);

    const historicOnly = await t.json<{ count: number; readings: Array<{ kind: string }> }>(
      '/readings/summary?sensor=SERIAL-001&window=1h&kind=historic',
    );
    expect(historicOnly.count).toBe(1);
    expect(historicOnly.readings[0]!.kind).toBe('historic');

    const wide = await t.json<{ min: number; max: number; count: number }>('/readings/summary?sensor=SERIAL-001&window=24h');
    expect(wide.count).toBe(6);
    expect(wide.min).toBe(100);
    expect(wide.max).toBe(200);

    expect((await t.request('/readings/summary?sensor=SERIAL-001&kind=other')).status).toBe(400);
    expect((await t.request('/readings/summary?sensor=SERIAL-001&window=2h')).status).toBe(400);
    expect((await t.request('/readings/summary')).status).toBe(400);
  });

  it('returns an empty summary when nothing falls in the window', async () => {
    const t = testApp({ now: 1_900_000_000 });
    await t.request('/sensors', post(SENSOR));
    await t.request('/readings', post({ readings: [reading(1, 100)] }));
    expect(await t.json('/readings/summary?sensor=SERIAL-001&window=1h')).toEqual({
      min: null, max: null, avg: null, count: 0, firstAt: null, lastAt: null, readings: [],
    });
  });
});
