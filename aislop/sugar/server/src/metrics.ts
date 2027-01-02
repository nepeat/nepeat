import type { Reading } from './store.js';

export const METRIC_NAME = 'sugar_glucose_mgdl';

const escapeLabel = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n');

/** One line of Prometheus text exposition for a reading. */
export function prometheusLine(reading: Reading): string {
  return `${METRIC_NAME}{sensor="${escapeLabel(reading.sensorSerial)}"} ${reading.valueMgdl} ${reading.measuredAt}`;
}

export function prometheusBody(readings: Reading[]): string {
  return `${readings.map(prometheusLine).join('\n')}\n`;
}

export interface MetricsWriter {
  write(readings: Reading[]): Promise<void>;
  close?(): Promise<void>;
}

export interface MetricsOptions {
  url: string | undefined;
  fetch?: typeof fetch;
  log?: (message: string) => void;
}

/**
 * Writes accepted readings to VictoriaMetrics through its Prometheus import endpoint.
 * Writes are fire-and-forget: a failing metrics server must never fail an ingest.
 */
export function metricsWriter(options: MetricsOptions): MetricsWriter {
  const log = options.log ?? ((message: string) => console.warn(message));
  const doFetch = options.fetch ?? fetch;
  const base = options.url?.trim().replace(/\/+$/, '');
  if (!base) {
    let said = false;
    return {
      write: async () => {
        if (said) return;
        said = true;
        log('VM_URL is not set; skipping VictoriaMetrics writes');
      },
    };
  }
  const endpoint = `${base}/api/v1/import/prometheus`;
  return {
    write: async (readings) => {
      if (readings.length === 0) return;
      try {
        const response = await doFetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: prometheusBody(readings),
        });
        if (!response.ok) log(`VictoriaMetrics import failed with HTTP ${response.status}`);
      } catch (error) {
        log(`VictoriaMetrics import failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  };
}
