/** The one connection that every page shares. */
import { useEffect, useState } from 'preact/hooks';
import { messageOf } from '@aislop/frontend/events';
import { isCradle } from '../data/catalogue.js';
import { signaturePicture } from '../imager/signature.js';
import type { Attribute, BeepWay, HidLink, Picture, Scan, Scanner } from '../protocol/types.js';
import { askForSerial, openSerial } from '../protocol/serial.js';
import { SnapiScanner } from '../protocol/snapi.js';
import { PartsMissing } from '../protocol/scan-parts.js';
import { SsiScanner } from '../protocol/ssi.js';
import { Secrets, Trace } from '../protocol/trace.js';
import { collections, hex4 } from '../probe/device.js';
import { BUILD } from './build.js';
import { askForHid, askForUsb, knownHid, openBulk, openHid, speaksSnapi } from '../protocol/web.js';

export interface LabState {
  scanner?: Scanner;
  busy: boolean;
  /** There is a trace to hand out. It stays after the scanner is gone. */
  traced: boolean;
  error?: string;
  /** A Zebra device that was chosen while in a USB mode other than SNAPI. */
  other?: HIDDevice;
  /** Attributes 533, 534, 535, 20004 and whatever pages have read since. */
  attributes: ReadonlyMap<number, Attribute>;
  /** Newest first, at most 500. */
  scans: readonly Scan[];
  /** Newest first, at most 12. */
  pictures: readonly Picture[];
}

export const IDENTITY = [533, 534, 535, 20004];

let state: LabState = { busy: false, traced: false, attributes: new Map(), scans: [], pictures: [] };
const listeners = new Set<() => void>();

function update(change: Partial<LabState>): void {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}

export const lab = () => state;

export function useLab(): LabState {
  const [current, show] = useState(state);
  useEffect(() => {
    const changed = () => show(state);
    changed();
    listeners.add(changed);
    return () => void listeners.delete(changed);
  }, []);
  return current;
}

export function remember(attributes: Iterable<Attribute>): void {
  const all = new Map(state.attributes);
  for (const attribute of attributes) all.set(attribute.id, attribute);
  update({ attributes: all });
}

export function clearScans(): void { update({ scans: [] }); }
export function fail(error: unknown): void {
  tape?.trace.note(error instanceof PartsMissing ? `${error.message}, code type ${error.codeType}` : messageOf(error));
  update({ error: messageOf(error) });
}
export function forgive(): void { update({ error: undefined }); }

/** What went over the link since the scanner was connected. */
let tape: { trace: Trace; device: object } | undefined;

function record(link: HidLink, device: object = { name: link.name }): HidLink {
  tape = { trace: new Trace(20000), device };
  update({ traced: true });
  return tape.trace.wrap(link);
}

/** The trace as a file. `mask` replaces the serial number and Bluetooth addresses that are known by x. */
export function traceJson(scans: boolean, mask: boolean): string {
  if (!tape) return '';
  const secrets = new Secrets();
  tape.trace.learn(secrets);
  for (const attribute of state.attributes.values()) secrets.learn(attribute);
  const about = {
    made: new Date().toISOString(), build: BUILD, browser: navigator.userAgent, device: tape.device,
    identity: IDENTITY.flatMap(id => state.attributes.get(id) ?? []),
    beepWay: state.scanner?.beepWay, beepWays: state.scanner?.beepWays, scans, mask,
  };
  return JSON.stringify({ ...(mask ? secrets.clean(about) as object : about), trace: tape.trace.export(mask ? secrets : undefined, scans) }, null, 1);
}

export const cradle = () => isCradle(state.attributes.get(533)?.value);
const beepKey = () => cradle() ? 'stripes.beep-way.cradle' : 'stripes.beep-way';

/** Keeps the way that was heard, for this and later connections. */
export function chooseBeepWay(way: BeepWay): void {
  if (state.scanner) state.scanner.beepWay = way;
  localStorage.setItem(beepKey(), way);
  update({});
}

/** Of the video only the newest frame stays, so that it does not push the pictures out. */
function keep(picture: Picture): void {
  const older = picture.mode === 'video' ? state.pictures.filter(one => one.mode !== 'video') : state.pictures;
  update({ pictures: [picture, ...older].slice(0, 12) });
}

/** Takes a scanner into use, real or simulated. */
export async function adopt(scanner: Scanner): Promise<void> {
  await state.scanner?.close().catch(() => {});
  scanner.on('scan', scan => {
    // It slept while connecting and has no management: a scan says that it is awake.
    if (scanner instanceof SnapiScanner && !scanner.can.manage) {
      void scanner.begin().then(async () => remember((await scanner.getAttributes(IDENTITY)).values())).catch(() => {});
    }
    update({ scans: [scan, ...state.scans].slice(0, 500) });
    try {
      const picture = signaturePicture(scan);
      if (picture) keep(picture);
    } catch (error) {
      fail(error);
    }
  });
  scanner.on('picture', keep);
  scanner.on('fault', fail);
  scanner.on('close', () => { if (state.scanner === scanner) update({ scanner: undefined }); });
  if (!(scanner instanceof SnapiScanner)) tape = undefined;
  update({ scanner, traced: tape !== undefined, attributes: new Map(), pictures: [] });
  if (scanner.can.manage) remember((await scanner.getAttributes(IDENTITY)).values());
  // A cradle takes the action for itself and stays quiet. The report for the beeper goes on to the scanner.
  const way = localStorage.getItem(beepKey()) ?? (cradle() ? 'report' : '');
  scanner.beepWay = scanner.beepWays.find(one => one === way) ?? scanner.beepWay;
}

async function start(find: () => Promise<Scanner | undefined>): Promise<void> {
  if (state.busy) return;
  update({ busy: true, error: undefined, other: undefined });
  try {
    const scanner = await find();
    if (scanner) await adopt(scanner);
  } catch (error) {
    fail(error);
  } finally {
    update({ busy: false });
  }
}

async function snapi(device: HIDDevice | undefined): Promise<Scanner | undefined> {
  if (!device) return undefined;
  if (!speaksSnapi(device)) {
    update({ other: device });
    location.hash = 'scanner';
    return undefined;
  }
  // The same device opened twice would be shut by closing the first.
  await state.scanner?.close().catch(() => {});
  const scanner = new SnapiScanner(record(await openHid(device), { name: device.productName, productId: hex4(device.productId), collections: collections(device.collections) }));
  try {
    await scanner.begin();
  } catch (error) {
    fail(error);
  }
  return scanner.closed ? undefined : scanner;
}

export const connect = () => start(async () => snapi(await askForHid()));
export const connectSerial = () => start(async () => {
  const port = await askForSerial();
  if (!port) return undefined;
  const scanner = new SsiScanner(await openSerial(port));
  try {
    await scanner.begin();
  } catch (error) {
    fail(error);
  }
  return scanner;
});
/** Without a question, when the browser already knows the scanner. */
export const reconnect = () => start(async () => 'hid' in navigator ? snapi(await knownHid()) : undefined);
export const simulate = () => start(async () => (await import('../sim/index.js')).simulatedScanner(record));
export const disconnect = async () => { await state.scanner?.close().catch(fail); };

// Plugged in again, or back after a change of the USB mode.
if ('hid' in navigator) {
  navigator.hid.addEventListener('connect', ({ device }) => {
    if (!state.scanner && speaksSnapi(device)) void start(() => snapi(device));
  });
}

/** Pictures come over a second interface, which the browser asks for separately. */
export async function connectPictures(): Promise<void> {
  try {
    state.scanner?.attachPictures(await openBulk(await askForUsb()));
    update({});
  } catch (error) {
    fail(error);
  }
}
