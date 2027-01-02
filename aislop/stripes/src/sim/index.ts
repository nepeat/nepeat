/** A scanner without hardware: the real protocol code on top of simulated links. */
import { SnapiScanner } from '../protocol/snapi.js';
import type { BulkLink, HidLink, Scanner } from '../protocol/types.js';
import type { Known } from './attributes.js';
import { Device, type Faults, type Personality, type SimEvents, type SimState } from './device.js';

export type { Faults, Personality, SimEvents, SimState };
export type { Tone } from './beeps.js';

const device = new Device();

export const simulatedLinks = () => ({ hid: device.hid(), bulk: device.bulk() });

export async function simulatedScanner(wrap = (link: HidLink) => link, wrapPictures = (link: BulkLink) => link): Promise<Scanner> {
  const { hid, bulk } = simulatedLinks();
  const scanner = new SnapiScanner(wrap(hid));
  scanner.attachPictures(wrapPictures(bulk));
  // Asleep or out of range it connects like the real one, without management.
  await scanner.begin().catch(() => {});
  return scanner;
}

const control = {
  scan: (text: string, codeType: number) => device.scan(text, codeType),
  signature: () => device.signature(),
  press: () => device.press(),
  hold: (on: boolean) => device.hold(on),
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
  fault: (faults: Faults) => void Object.assign(device.faults, faults),
  unplug: () => device.unplug(),
  report: (id: number, data: ArrayLike<number>) => device.report(id, data),
  transfer: (endpoint: number, data: Uint8Array) => device.transfer(endpoint, data),
  attribute: (one: Known) => device.attribute(one),
};

export const simulator = () => control;
