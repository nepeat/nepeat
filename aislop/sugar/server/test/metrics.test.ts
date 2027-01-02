import { describe, expect, it } from 'vitest';
import { METRIC_NAME, metricsExporter, metricsWriter, prometheusBody, prometheusLine } from '../src/metrics.js';
import { Store, type ExportedReading } from '../src/store.js';
import { post, SENSOR, testApp } from './helpers.js';

const reading: ExportedReading = {
  userId: 'household',
  sensorSerial: 'SERIAL-001',
  valueMgdl: 123.5,
  measuredAt: 1_700_000_060,
  kind: 'realtime',
  lifeCount: 1,
  quality: null,
};

const okFetch = (calls: Array<{ url: string; body: string; signal: AbortSignal | null | undefined }>) =>
  (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), body: String(init?.body), signal: init?.signal });
    return new Response(null, { status: 204 });
  }) as typeof fetch;

describe('VictoriaMetrics export', () => {
  it('formats gauge lines with sensor and kind labels', () => {
    expect(METRIC_NAME).toBe('sugar_glucose_mgdl');
    expect(prometheusLine(reading)).toBe('sugar_glucose_mgdl{user="household",sensor="SERIAL-001",kind="realtime"} 123.5 1700000060');
    expect(prometheusLine({ ...reading, kind: 'historic', sensorSerial: 'a"b\\c' })).toBe(
      'sugar_glucose_mgdl{user="household",sensor="a\\"b\\\\c",kind="historic"} 123.5 1700000060',
    );
    expect(prometheusBody([reading, { ...reading, measuredAt: 1_700_000_120 }])).toBe(
      'sugar_glucose_mgdl{user="household",sensor="SERIAL-001",kind="realtime"} 123.5 1700000060\nsugar_glucose_mgdl{user="household",sensor="SERIAL-001",kind="realtime"} 123.5 1700000120\n',
    );
  });

  it('posts accepted readings to /api/v1/import/prometheus with a timeout signal', async () => {
    const calls: Array<{ url: string; body: string; signal: AbortSignal | null | undefined }> = [];
    const metrics = metricsWriter({ url: 'http://vm:8428/', fetch: okFetch(calls), log: () => {} });
    const t = testApp({ metrics });
    await t.request('/sensors', post(SENSOR));
    const response = await t.request('/readings', post({
      readings: [{ sensorSerial: 'SERIAL-001', valueMgdl: 100, lifeCount: 1, kind: 'realtime' }],
    }));
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://vm:8428/api/v1/import/prometheus');
    expect(calls[0]!.body).toBe('sugar_glucose_mgdl{user="household",sensor="SERIAL-001",kind="realtime"} 100 1700000060\n');
    expect(calls[0]!.signal).toBeInstanceOf(AbortSignal);
    // A duplicate upload is not exported twice.
    await t.request('/readings', post({
      readings: [{ sensorSerial: 'SERIAL-001', valueMgdl: 100, lifeCount: 1, kind: 'realtime' }],
    }));
    expect(calls).toHaveLength(1);
  });

  it('keeps two kinds at one lifeCount apart by the kind label', async () => {
    const calls: Array<{ url: string; body: string; signal: AbortSignal | null | undefined }> = [];
    const metrics = metricsWriter({ url: 'http://vm:8428', fetch: okFetch(calls), log: () => {} });
    const t = testApp({ metrics });
    await t.request('/sensors', post(SENSOR));
    await t.request('/readings', post({
      readings: [
        { sensorSerial: 'SERIAL-001', valueMgdl: 100, lifeCount: 5, kind: 'realtime' },
        { sensorSerial: 'SERIAL-001', valueMgdl: 101, lifeCount: 5, kind: 'historic' },
      ],
    }));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toBe(
      'sugar_glucose_mgdl{user="household",sensor="SERIAL-001",kind="historic"} 101 1700000300\n' +
      'sugar_glucose_mgdl{user="household",sensor="SERIAL-001",kind="realtime"} 100 1700000300\n',
    );
  });

  it('skips writes and logs once when VM_URL is unset', async () => {
    const logs: string[] = [];
    const metrics = metricsWriter({ url: undefined, log: (line) => logs.push(line) });
    const t = testApp({ metrics });
    await t.request('/sensors', post(SENSOR));
    for (let i = 1; i <= 3; i += 1) {
      await t.request('/readings', post({ readings: [{ sensorSerial: 'SERIAL-001', valueMgdl: 100, lifeCount: i, kind: 'realtime' }] }));
    }
    expect(logs).toEqual(['VM_URL is not set; skipping VictoriaMetrics writes']);
    expect(t.store.pendingExport(10)).toHaveLength(0);
  });

  it('does not fail an ingest when VictoriaMetrics is unreachable, and retries on the next ingest', async () => {
    const logs: string[] = [];
    let fail = true;
    const bodies: string[] = [];
    const flaky = (async (_input: string | URL | Request, init?: RequestInit) => {
      if (fail) throw new Error('connection refused');
      bodies.push(String(init?.body));
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const metrics = metricsWriter({ url: 'http://vm:8428', fetch: flaky, log: (line) => logs.push(line) });
    const t = testApp({ metrics });
    await t.request('/sensors', post(SENSOR));
    const response = await t.request('/readings', post({
      readings: [{ sensorSerial: 'SERIAL-001', valueMgdl: 100, lifeCount: 1, kind: 'realtime' }],
    }));
    expect(response.status).toBe(200);
    expect(logs).toEqual(['VictoriaMetrics import failed: connection refused']);
    expect(t.store.pendingExport(10)).toHaveLength(1);

    // The app retries the same reading (a duplicate) and the pending point is exported once.
    fail = false;
    const retry = await t.request('/readings', post({
      readings: [{ sensorSerial: 'SERIAL-001', valueMgdl: 100, lifeCount: 1, kind: 'realtime' }],
    }));
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ accepted: 0, duplicates: 1 });
    expect(bodies).toEqual(['sugar_glucose_mgdl{user="household",sensor="SERIAL-001",kind="realtime"} 100 1700000060\n']);
    expect(t.store.pendingExport(10)).toHaveLength(0);
  });

  it('retries after a non-2xx response', async () => {
    const logs: string[] = [];
    const statuses = [500, 204];
    const flaky = (async () => new Response(null, { status: statuses.shift() ?? 204 })) as typeof fetch;
    const metrics = metricsWriter({ url: 'http://vm:8428', fetch: flaky, log: (line) => logs.push(line) });
    const t = testApp({ metrics });
    await t.request('/sensors', post(SENSOR));
    await t.request('/readings', post({
      readings: [{ sensorSerial: 'SERIAL-001', valueMgdl: 100, lifeCount: 1, kind: 'realtime' }],
    }));
    expect(logs).toEqual(['VictoriaMetrics import failed with HTTP 500']);
    expect(t.store.pendingExport(10)).toHaveLength(1);
    await t.request('/readings', post({ readings: [] }));
    expect(t.store.pendingExport(10)).toHaveLength(0);
  });

  it('aborts a hung VictoriaMetrics write after the timeout and keeps the point pending', async () => {
    const logs: string[] = [];
    const hanging = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')));
      })) as typeof fetch;
    const metrics = metricsWriter({ url: 'http://vm:8428', fetch: hanging, log: (line) => logs.push(line), timeoutMs: 20 });
    const t = testApp({ metrics });
    await t.request('/sensors', post(SENSOR));
    const started = Date.now();
    const response = await t.request('/readings', post({
      readings: [{ sensorSerial: 'SERIAL-001', valueMgdl: 100, lifeCount: 1, kind: 'realtime' }],
    }));
    expect(response.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^VictoriaMetrics import failed: /);
    expect(t.store.pendingExport(10)).toHaveLength(1);
  });

  it('drains pending readings in batches and marks them only after success', async () => {
    const store = new Store(':memory:');
    store.createSensor('household', { ...SENSOR, receiverId: 1630810673, label: null });
    store.ingest('household', [
      { sensorSerial: 'SERIAL-001', valueMgdl: 100, measuredAt: 1_700_000_060, kind: 'realtime', lifeCount: 1, quality: null },
      { sensorSerial: 'SERIAL-001', valueMgdl: 101, measuredAt: 1_700_000_120, kind: 'realtime', lifeCount: 2, quality: null },
    ], 1_800_000_000);
    const seen: number[][] = [];
    const exporter = metricsExporter(store, {
      write: async (readings) => {
        seen.push(readings.map((r) => r.lifeCount));
        return seen.length === 1 ? false : true;
      },
    });
    await exporter.drain();
    expect(store.pendingExport(10).map((r) => r.lifeCount)).toEqual([1, 2]);
    await exporter.drain();
    expect(seen).toEqual([[1, 2], [1, 2]]);
    expect(store.pendingExport(10)).toEqual([]);
  });
});
