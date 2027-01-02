import { Hono } from 'hono';
import type { ExportedReading, Reading, SugarStorage } from './store.js';

export const METRIC_NAME = 'sugar_glucose_mgdl';
export const VM_TIMEOUT_MS = 5000;
const EXPORT_BATCH = 1000;

const escapeLabel = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n');

/** One line of Prometheus text exposition for a reading, tagged with its owner and sensor. */
export function prometheusLine(reading: ExportedReading | (Reading & { userId?: string })): string {
  const user = reading.userId ?? 'unknown';
  return `${METRIC_NAME}{user="${escapeLabel(user)}",sensor="${escapeLabel(reading.sensorSerial)}",kind="${escapeLabel(reading.kind)}"} ${reading.valueMgdl} ${reading.measuredAt}`;
}

export function prometheusBody(readings: ExportedReading[]): string {
  return `${readings.map(prometheusLine).join('\n')}\n`;
}

export interface MetricsWriter {
  /** Sends one batch. Resolves true when the metrics store accepted it. */
  write(readings: ExportedReading[]): Promise<boolean>;
}

export interface MetricsOptions {
  url: string | undefined;
  fetch?: typeof fetch;
  log?: (message: string) => void;
  timeoutMs?: number;
}

/**
 * Writes readings to VictoriaMetrics through its Prometheus import endpoint.
 * Never throws: a failing metrics server must not fail an ingest.
 */
export function metricsWriter(options: MetricsOptions): MetricsWriter {
  const log = options.log ?? ((message: string) => console.warn(message));
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? VM_TIMEOUT_MS;
  const base = options.url?.trim().replace(/\/+$/, '');
  if (!base) {
    let said = false;
    return {
      write: () => {
        if (!said) {
          said = true;
          log('VM_URL is not set; skipping VictoriaMetrics writes');
        }
        return Promise.resolve(true);
      },
    };
  }
  const endpoint = `${base}/api/v1/import/prometheus`;
  return {
    write: async (readings) => {
      if (readings.length === 0) return true;
      try {
        const response = await doFetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: prometheusBody(readings),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
          log(`VictoriaMetrics import failed with HTTP ${response.status}`);
          return false;
        }
        return true;
      } catch (error) {
        log(`VictoriaMetrics import failed: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    },
  };
}

export interface Exporter {
  /** Exports pending readings in order; stops at the first failed batch so the next call retries it. */
  drain(): Promise<void>;
}

/** Exports every unexported reading, marking each batch only after the metrics store accepted it. */
export function metricsExporter(store: SugarStorage, writer: MetricsWriter): Exporter {
  let running: Promise<void> | null = null;
  const drainOnce = async () => {
    for (;;) {
      const batch = store.pendingExport(EXPORT_BATCH);
      if (batch.length === 0) return;
      if (!(await writer.write(batch))) return;
      store.markExported(batch);
      if (batch.length < EXPORT_BATCH) return;
    }
  };
  return {
    drain: () => {
      if (!running) running = drainOnce().finally(() => (running = null));
      return running;
    },
  };
}

/**
 * Prometheus text exposition for the scrape endpoint. Served on its own port (METRICS_PORT),
 * never on the public HTTP port: it has no sign-in and exposes per-user counts.
 */
export function scrapeMetrics(store: SugarStorage, now: number, version: string): string {
  const snapshot = store.metricsSnapshot(now);
  const lines: string[] = [];
  const metric = (name: string, help: string, type: 'gauge' | 'counter', samples: string[]) => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...samples);
  };
  metric('sugar_build_info', 'Build information of the sugar server.', 'gauge', [`sugar_build_info{version="${escapeLabel(version)}"} 1`]);
  metric('sugar_users', 'Number of user accounts.', 'gauge', [`sugar_users ${snapshot.users}`]);
  metric('sugar_device_tokens_active', 'Number of active device credentials (issued by device sign-in).', 'gauge', [`sugar_device_tokens_active ${snapshot.activeDeviceTokens}`]);
  metric('sugar_sessions_active', 'Number of active web sessions.', 'gauge', [`sugar_sessions_active ${snapshot.activeSessions}`]);
  metric(
    'sugar_sensors',
    'Number of sensors by user and state.',
    'gauge',
    snapshot.perUser.flatMap((user) => [
      `sugar_sensors{user="${escapeLabel(user.userId)}",state="active"} ${user.activeSensors}`,
      `sugar_sensors{user="${escapeLabel(user.userId)}",state="ended"} ${user.endedSensors}`,
    ]),
  );
  metric(
    'sugar_readings',
    'Stored readings by user.',
    'gauge',
    snapshot.perUser.map((user) => `sugar_readings{user="${escapeLabel(user.userId)}"} ${user.readings}`),
  );
  metric(
    'sugar_readings_pending_export',
    'Readings not yet accepted by the metrics store, by user.',
    'gauge',
    snapshot.perUser.map((user) => `sugar_readings_pending_export{user="${escapeLabel(user.userId)}"} ${user.pendingExport}`),
  );
  metric(
    'sugar_data_keys',
    'Stored per-user data keys by user.',
    'gauge',
    snapshot.perUser.map((user) => `sugar_data_keys{user="${escapeLabel(user.userId)}"} ${user.dataKeys}`),
  );
  return `${lines.join('\n')}\n`;
}

export interface MetricsAppOptions {
  store: SugarStorage;
  now: () => number;
  version: string;
}

export function createMetricsApp({ store, now, version }: MetricsAppOptions) {
  const app = new Hono();
  app.get('/metrics', (c) => c.body(scrapeMetrics(store, now(), version), 200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' }));
  app.get('/healthz', (c) => c.json({ ok: true, version }));
  return app;
}
