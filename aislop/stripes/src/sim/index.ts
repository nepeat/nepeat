/** A scanner without hardware: the real protocol code on top of simulated links. */
import { SnapiScanner } from '../protocol/snapi.js';
import type { Scanner } from '../protocol/types.js';
import { Device, type Personality, type SimEvents, type SimState } from './device.js';

export type { Personality, SimEvents, SimState };
export type { Tone } from './beeps.js';

const device = new Device();

export const simulatedLinks = () => ({ hid: device.hid(), bulk: device.bulk() });

export async function simulatedScanner(): Promise<Scanner> {
  const { hid, bulk } = simulatedLinks();
  const scanner = new SnapiScanner(hid);
  scanner.attachPictures(bulk);
  // Asleep or out of range it connects like the real one, without management.
  await scanner.begin().catch(() => {});
  return scanner;
}

const control = {
  scan: (text: string, codeType: number) => device.scan(text, codeType),
  press: () => device.press(),
  get personality() { return device.personality; },
  set personality(kind: Personality) { device.personality = kind; },
  state: {
    now: () => device.state(),
    on: <K extends keyof SimEvents>(event: K, listener: (value: SimEvents[K]) => void) => device.events.on(event, listener),
  },
  asleep: (on: boolean) => device.asleep(on),
  outOfRange: (on: boolean) => device.outOfRange(on),
  inCradle: (on: boolean) => device.inCradle(on),
  restart: () => device.restart(),
};

export const simulator = () => control;
