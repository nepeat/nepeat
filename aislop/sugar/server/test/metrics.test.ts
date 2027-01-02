import { describe, expect, it } from 'vitest';
import { METRIC_NAME, metricsWriter, prometheusBody, prometheusLine } from '../src/metrics.js';
import type { Reading } from '../src/store.js';
import { post, SENSOR, testApp } from './helpers.js';

const reading: Reading = {
  sensorSerial: 'SERIAL-001',
  valueMgdl: 123.5,
  measuredAt: 1_700_000_060,
  kind: 'realtime',
  lifeCount: 1,
  quality: null,
};

describe('VictoriaMetrics export', () => {
  it('formats gauge lines in Prometheus exposition format', () => {
    expect(METRIC_NAME).toBe('sugar_glucose_mgdl');
    expect(prometheusLine(reading)).toBe('sugar_glucose_mgdl{sensor="SERIAL-001"} 123.5 1700000060');
    expect(prometheusLine({ ...reading, sensorSerial: 'a"b\\c' })).toBe('sugar_glucose_mgdl{sensor="a\\"b\\\\c"} 123.5 1700000060');
    expect(prometheusBody([reading, { ...reading, measuredAt: 1_700_000_120 }])).toBe(
      'sugar_glucose_mgdl{sensor="SERIAL-001"} 123.5 1700000060\nsugar_glucose_mgdl{sensor="SERIAL-001"} 123.5 1700000120\n',
    );
  });

  it('posts accepted readings to /api/v1/import/prometheus', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), body: String(init?.body) });
      return new Response('', { status: 204 });
    }) as typeof fetch;
    const metrics = metricsWriter({ url: 'http://vm:8428/', fetch: fakeFetch, log: () => {} });
    const t = testApp({ metrics });
    await t.request('/sensors', post(SENSOR));
    const response = await t.request('/readings', post({
      readings: [{ sensorSerial: 'SERIAL-001', valueMgdl: 100, lifeCount: 1, kind: 'realtime' }],
    }));
    expect(response.status).toBe(200);
    expect(calls).toEqual([
      { url: 'http://vm:8428/api/v1/import/prometheus', body: 'sugar_glucose_mgdl{sensor="SERIAL-001"} 100 1700000060\n' },
    ]);
    // A duplicate upload is not exported twice.
    await t.request('/readings', post({
      readings: [{ sensorSerial: 'SERIAL-001', valueMgdl: 100, lifeCount: 1, kind: 'realtime' }],
    }));
    expect(calls).toHaveLength(1);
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
  });

  it('does not fail an ingest when VictoriaMetrics is unreachable', async () => {
    const logs: string[] = [];
    const failing = (async () => {
      throw new Error('connection refused');
    }) as typeof fetch;
    const metrics = metricsWriter({ url: 'http://vm:8428', fetch: failing, log: (line) => logs.push(line) });
    const t = testApp({ metrics });
    await t.request('/sensors', post(SENSOR));
    const response = await t.request('/readings', post({
      readings: [{ sensorSerial: 'SERIAL-001', valueMgdl: 100, lifeCount: 1, kind: 'realtime' }],
    }));
    expect(response.status).toBe(200);
    expect(logs).toEqual(['VictoriaMetrics import failed: connection refused']);
  });
});
