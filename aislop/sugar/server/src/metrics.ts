import type { Reading, Store } from './store.js';

export const METRIC_NAME = 'sugar_glucose_mgdl';
export const VM_TIMEOUT_MS = 5000;
const EXPORT_BATCH = 1000;

const escapeLabel = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n');

/** One line of Prometheus text exposition for a reading. */
export function prometheusLine(reading: Reading): string {
  return `${METRIC_NAME}{sensor="${escapeLabel(reading.sensorSerial)}",kind="${escapeLabel(reading.kind)}"} ${reading.valueMgdl} ${reading.measuredAt}`;
}

export function prometheusBody(readings: Reading[]): string {
  return `${readings.map(prometheusLine).join('\n')}\n`;
}

export interface MetricsWriter {
  /** Sends one batch. Resolves true when the metrics store accepted it. */
  write(readings: Reading[]): Promise<boolean>;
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
export function metricsExporter(store: Store, writer: MetricsWriter): Exporter {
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
