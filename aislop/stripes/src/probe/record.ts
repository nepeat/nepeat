/** Everything the probe found, and the one file made of it. */
import { Secrets, Trace } from '../protocol/trace.js';
import type { Reading } from './checks.js';

export const STATES = ['In the cradle', 'Out of the cradle', 'Asleep', 'Out of range'] as const;

export interface Scanned { step: string; codeType: number; codeName: string; length: number; counters?: string }

export interface Found {
  browser: { agent: string; platform: string; supported: Record<string, boolean> };
  hid: unknown[];
  usb: unknown[];
  serial: unknown[];
  readings: Record<string, Reading>;
  watched: Record<string, 'did' | 'did not'>;
  actions: { name: string; result: string }[];
  scans: Scanned[];
  pictures: unknown[];
  errors: string[];
}

export function exportJson(found: Found, trace: Trace, secrets: Secrets): string {
  const scans = found.scans.map(scan => ({ ...scan, data: 'x'.repeat(scan.length) }));
  const rest = secrets.clean({ made: new Date().toISOString(), ...found, scans }) as object;
  return JSON.stringify({ ...rest, trace: trace.export(secrets) }, null, 1);
}
