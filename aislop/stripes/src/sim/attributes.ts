/** What the simulated scanner and its cradle know about themselves. Every identity here is invented. */
import { SETTINGS, type Setting } from '../data/catalogue.js';
import type { Attribute } from '../protocol/types.js';

export interface Known extends Attribute {
  writable: boolean;
}

export const MODEL = 533;
export const DOCUMENTS_MODEL = 'SIM-DOCS';
export const CRADLE_MODEL = 'CR2278-SIM';
/** What the real cradle says in its feature reports: the firmware, and names in place of values. */
export const FEATURES: Record<number, string> = { 0x31: 'SIMFW-001', 0x32: 'Hardware Revision', 0x33: 'Engine Code', 0x34: 'Class Code', 0x35: ':D:C:V:b:F:Q0' };
/** What a cradle has of the attributes here. */
export const CRADLE_IDS: ReadonlySet<number> = new Set([128, 150, 256, 258, 259, 533, 534, 535, 541, 614, 616, 670, 1281, 1297, 1299, 1354, 1713, 6000, 6002, 6004, 20004, 20008]);
export const IN_CRADLE = 25000;
export const CHARGING = 25002;
export const BATTERY_FULL = 30042;
export const BEEPER_AND_LIGHTS = 6000;
export const RESTART = 6004;

function setting({ id, type, default: preset }: Setting): Known {
  if (type === 'string') return { id, type: 'S', value: String(preset ?? ''), writable: true };
  if (type === 'array') return { id, type: 'A', element: 'B', value: [], writable: true };
  const value = Number(preset ?? 0);
  const letter = type === 'flag' ? 'F' : type === 'word' || value > 0xff ? 'W' : 'B';
  return { id, type: letter, value, writable: true };
}

const fact = (id: number, type: Attribute['type'], value: Attribute['value'], writable = false): Known => ({ id, type, value, writable });

export function factory(): Map<number, Known> {
  const all = [
    ...SETTINGS.map(setting),
    fact(MODEL, 'S', CRADLE_MODEL),
    fact(534, 'S', 'SIM0000000001'),
    fact(535, 'S', '14MAR25'),
    fact(541, 'A', [0x02, 0, 0, 0, 0, 0x01]),
    fact(614, 'S', '02APR25'),
    fact(616, 'S', 'factory', true),
    fact(20004, 'S', 'SIMFW-001'),
    fact(20008, 'S', 'SIMDEC-001'),
    fact(IN_CRADLE, 'F', 1),
    fact(CHARGING, 'F', 1),
    fact(BATTERY_FULL, 'F', 0),
    fact(30012, 'B', 86),
    fact(30013, 'B', 97),
    fact(30016, 'B', 27),
    fact(30021, 'W', 112),
    fact(BEEPER_AND_LIGHTS, 'X', 0, true),
    fact(6002, 'A', [...'CR2278-SIM SIM0000000001'].map(char => char.charCodeAt(0))),
    fact(RESTART, 'X', 0, true),
  ].map(one => [one.id, one.type === 'A' ? { element: 'B', ...one } : one] as const);
  return new Map(all.sort(([a], [b]) => a - b));
}
