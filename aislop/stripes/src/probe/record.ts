/** Everything that was found out about a scanner, and the one file made of it. */
import { Secrets, Trace } from '../protocol/trace.js';
import type { Reading } from './checks.js';
import type { Picked } from './device.js';

export const STATES = ['In the cradle', 'Out of the cradle', 'Asleep', 'Out of range'] as const;

export interface Scanned { step: string; codeType: number; codeName: string; length: number; counters?: string }

export interface Found {
  browser: { agent: string; platform: string; supported: Record<string, boolean> };
  hid: Picked[];
  usb: unknown[];
  serial: unknown[];
  readings: Record<string, Reading>;
  watched: Record<string, 'did' | 'did not'>;
  actions: { name: string; result: string }[];
  scans: Scanned[];
  pictures: unknown[];
  errors: string[];
}

export const nothing = (browser: Found['browser']): Found => ({
  browser, hid: [], usb: [], serial: [], readings: {}, watched: {}, actions: [], scans: [], pictures: [], errors: [],
});

/** `mask` replaces the serial number and Bluetooth addresses that are known by x. `scans` includes what was scanned. */
export function exportJson(found: Found, trace: Trace, secrets: Secrets, { mask = true, scans = false, about = {} } = {}): string {
  const list = found.scans.map(scan => scans ? scan : { ...scan, data: 'x'.repeat(scan.length) });
  const rest = { made: new Date().toISOString(), withScans: scans, mask, ...about, ...found, scans: list };
  return JSON.stringify({ ...(mask ? secrets.clean(rest) as object : rest), trace: trace.export(mask ? secrets : undefined, scans) }, null, 1);
}
