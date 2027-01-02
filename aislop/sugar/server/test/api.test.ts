import { describe, expect, it } from 'vitest';
import { deriveReceiverId } from '../src/app.js';
import { post, SENSOR, testApp } from './helpers.js';

interface SensorBody {
  serial: string;
  lingoId: string;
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
  it('reads the first 4 ASCII bytes as a big-endian uint32', () => {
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
    for (const auth of [null, 'wrong']) {
      const response = await t.request('/sensors', { auth });
      expect(response.status).toBe(401);
      const body = (await response.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe('unauthorized');
      expect(typeof body.error.message).toBe('string');
    }
    expect((await t.request('/sensors')).status).toBe(200);
  });
});

describe('sensors', () => {
  it('creates a sensor, derives receiverId and applies defaults', async () => {
    const t = testApp();
    const response = await t.request('/sensors', post(SENSOR));
    expect(response.status).toBe(201);
    const sensor = (await response.json()) as SensorBody;
    expect(sensor).toEqual({
      serial: 'SERIAL-001',
      lingoId: 'a421xyz',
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

  it('rejects a duplicate serial with 409', async () => {
    const t = testApp();
    expect((await t.request('/sensors', post(SENSOR))).status).toBe(201);
    const again = await t.request('/sensors', post({ ...SENSOR, label: 'other' }));
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe('exists');
  });

  it('validates every field', async () => {
    const t = testApp();
    const bad = [
      { ...SENSOR, serial: '' },
      { ...SENSOR, lingoId: 'abc' },
      { ...SENSOR, lingoId: 'aé12' },
      { ...SENSOR, kAuth: '00'.repeat(15) },
      { ...SENSOR, kAuth: 'zz'.repeat(16) },
      { ...SENSOR, blePin: '010203' },
      { ...SENSOR, blePin: '0102030g' },
      { ...SENSOR, activationTime: 1.5 },
      { ...SENSOR, activationTime: '1700000000' },
      { ...SENSOR, label: 42 },
    ];
    for (const body of bad) {
      const response = await t.request('/sensors', post(body));
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('invalid_request');
    }
    const malformed = await t.request('/sensors', { method: 'POST', body: '{' });
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { error: { code: string } }).error.code).toBe('invalid_request');
  });

  it('lists sensors', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    await t.request('/sensors', post({ ...SENSOR, serial: 'SERIAL-002', lingoId: 'b999' }));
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
    expect((await t.request('/sensors/SERIAL-001', { method: 'PATCH', body: JSON.stringify({}) })).status).toBe(400);
    expect((await t.request('/sensors/SERIAL-001', { method: 'PATCH', body: JSON.stringify({ state: 'gone' }) })).status).toBe(400);
    expect((await t.request('/sensors/SERIAL-001', { method: 'PATCH', body: JSON.stringify({ blePin: 'xyz' }) })).status).toBe(400);
    expect((await t.request('/sensors/nope', { method: 'PATCH', body: JSON.stringify({ label: 'x' }) })).status).toBe(404);
  });

  it('soft-deletes by ending the sensor and keeping readings', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    await t.request('/readings', post({ readings: [reading(1, 100)] }));
    const response = await t.request('/sensors/SERIAL-001', { method: 'DELETE' });
    expect(response.status).toBe(204);
    const sensor = await t.json<SensorBody>('/sensors/SERIAL-001');
    expect(sensor.state).toBe('ended');
    expect(sensor.lastReadingAt).toBe(SENSOR.activationTime + 60);
    expect((await t.json<{ readings: unknown[] }>('/readings?sensor=SERIAL-001')).readings).toHaveLength(1);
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

  it('lets another device take an expired lease', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    await t.request('/sensors/SERIAL-001/lease', post({ deviceId: 'phone-1', ttlSeconds: 30 }));
    t.setNow(1_800_000_030);
    const taken = await t.json<{ deviceId: string; grantedAt: number; expiresAt: number }>(
      '/sensors/SERIAL-001/lease',
      post({ deviceId: 'phone-2', ttlSeconds: 10 }),
    );
    expect(taken.deviceId).toBe('phone-2');
    expect(taken.grantedAt).toBe(1_800_000_030);
    expect(taken.expiresAt).toBe(1_800_000_040);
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
    expect((await t.request('/sensors/SERIAL-001/lease', post({}))).status).toBe(400);
    expect((await t.request('/sensors/SERIAL-001/lease', post({ deviceId: 'x', ttlSeconds: 0 }))).status).toBe(400);
    expect((await t.request('/sensors/SERIAL-001/lease', post({ deviceId: 'x', ttlSeconds: 1.5 }))).status).toBe(400);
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
          reading(3, 102, { measuredAt: 1_700_000_500 }),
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
      { sensorSerial: 'SERIAL-001', lifeCount: 4, valueMgdl: 103, measuredAt: SENSOR.activationTime + 240, kind: 'realtime', quality: 1 },
      { sensorSerial: 'SERIAL-001', lifeCount: 5, valueMgdl: 104, measuredAt: SENSOR.activationTime + 300, kind: 'realtime', quality: null },
      { sensorSerial: 'SERIAL-001', lifeCount: 3, valueMgdl: 102, measuredAt: 1_700_000_500, kind: 'realtime', quality: null },
    ]);
    expect(t.sent).toEqual([
      'SERIAL-001:1700000060:100',
      'SERIAL-001:1700000120:101',
      'SERIAL-001:1700000500:102',
      'SERIAL-001:1700000240:103',
      'SERIAL-001:1700000300:104',
    ]);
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
    const bad = [
      { readings: 'nope' },
      { readings: [reading(1, 100), reading(2, 0)] },
      { readings: [{ ...reading(1, 100), kind: 'other' }] },
      { readings: [{ ...reading(1, 100), lifeCount: -1 }] },
      { readings: [{ ...reading(1, 100), measuredAt: 1.2 }] },
      { readings: [{ ...reading(1, 100), quality: 'good' }] },
      { readings: [{ ...reading(1, 100), sensorSerial: '' }] },
    ];
    for (const body of bad) {
      const response = await t.request('/readings', post(body));
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('invalid_request');
    }
    expect((await t.json<{ readings: unknown[] }>('/readings')).readings).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
  });

  it('orders by measuredAt and filters by sensor, from, to and limit', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    await t.request('/sensors', post({ ...SENSOR, serial: 'SERIAL-002', lingoId: 'b123' }));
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

  it('summarises a window', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    const base = SENSOR.activationTime;
    t.setNow(base + 3 * 3600);
    await t.request('/readings', post({
      readings: [
        reading(1, 100),
        reading(2, 120),
        reading(3, 140),
        reading(4, 160, { measuredAt: base + 2 * 3600 }),
        reading(5, 180, { measuredAt: base + 2 * 3600 + 60, kind: 'historic' }),
      ],
    }));
    const summary = await t.json<{
      min: number; max: number; avg: number; count: number; firstAt: number; lastAt: number; readings: unknown[];
    }>('/readings/summary?sensor=SERIAL-001&window=1h');
    expect(summary.min).toBe(160);
    expect(summary.max).toBe(180);
    expect(summary.avg).toBe(170);
    expect(summary.count).toBe(2);
    expect(summary.firstAt).toBe(base + 2 * 3600);
    expect(summary.lastAt).toBe(base + 2 * 3600 + 60);
    expect(summary.readings).toHaveLength(2);

    const wide = await t.json<{ min: number; max: number; count: number }>('/readings/summary?sensor=SERIAL-001&window=24h');
    expect(wide.count).toBe(5);
    expect(wide.min).toBe(100);
    expect(wide.max).toBe(180);

    t.setNow(base + 100 * 3600);
    expect(await t.json('/readings/summary?sensor=SERIAL-001&window=1h')).toEqual({
      min: null, max: null, avg: null, count: 0, firstAt: null, lastAt: null, readings: [],
    });
    expect((await t.request('/readings/summary?sensor=SERIAL-001&window=2h')).status).toBe(400);
    expect((await t.request('/readings/summary')).status).toBe(400);
  });
});
