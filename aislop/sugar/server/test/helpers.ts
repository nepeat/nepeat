import { createApp } from '../src/app.js';
import type { OidcSettings } from '../src/auth.js';
import { metricsExporter, prometheusLine, type MetricsWriter } from '../src/metrics.js';
import { Store } from '../src/store.js';

export const TOKEN = 'test-token';
export const NOW = 1_800_000_000;

export interface TestApp {
  app: ReturnType<typeof createApp>;
  store: Store;
  sent: string[];
  exported: string[];
  setNow(value: number): void;
  request(path: string, init?: RequestInit & { auth?: string | null }): Promise<Response>;
  json<T = unknown>(path: string, init?: RequestInit & { auth?: string | null }): Promise<T>;
}

export function testApp(
  options: {
    metrics?: MetricsWriter;
    now?: number;
    token?: string | undefined;
    oidc?: OidcSettings;
    fetch?: typeof fetch;
  } = {},
): TestApp {
  const store = new Store(':memory:');
  const sent: string[] = [];
  const exported: string[] = [];
  let now = options.now ?? NOW;
  const writer: MetricsWriter = options.metrics ?? {
    write: async (readings) => {
      for (const reading of readings) {
        sent.push(`${reading.sensorSerial}:${reading.measuredAt}:${reading.valueMgdl}:${reading.kind}`);
        exported.push(prometheusLine(reading));
      }
      return true;
    },
  };
  const exporter = metricsExporter(store, writer);
  const app = createApp({
    store,
    token: 'token' in options ? options.token : TOKEN,
    oidc: options.oidc,
    fetch: options.fetch,
    metrics: writer,
    exporter,
    now: () => now,
  });
  const request = (path: string, init: RequestInit & { auth?: string | null } = {}) => {
    const { auth, headers, ...rest } = init;
    const merged = new Headers(headers);
    if (auth !== null) merged.set('authorization', `Bearer ${auth ?? TOKEN}`);
    if (rest.body !== undefined && !merged.has('content-type')) merged.set('content-type', 'application/json');
    return Promise.resolve(app.request(path, { ...rest, headers: merged }));
  };
  return {
    app,
    store,
    sent,
    exported,
    setNow: (value) => {
      now = value;
    },
    request,
    json: async <T = unknown>(path: string, init?: RequestInit & { auth?: string | null }) => {
      const response = await request(path, init);
      if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
      return (await response.json()) as T;
    },
  };
}

export const SENSOR = {
  serial: 'SERIAL-001',
  accountId: 'a421xyz',
  kAuth: '00112233445566778899aabbccddeeff',
  blePin: '01020304',
  activationTime: 1_700_000_000,
};

export const post = (body: unknown, init: RequestInit = {}): RequestInit => ({
  method: 'POST',
  body: JSON.stringify(body),
  ...init,
});
