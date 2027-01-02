/**
 * The one connection that every page shares. Only this file asks the browser for devices, opens them and closes them:
 * one HID device for reports, its USB interface for pictures, or one serial port.
 */
import { useEffect, useState } from 'preact/hooks';
import { messageOf } from '@aislop/frontend/events';
import { isCradle } from '../data/catalogue.js';
import { settlePhoto } from '../imager/photo.js';
import { signaturePicture } from '../imager/signature.js';
import type { Attribute, BeepWay, BulkLink, HidLink, Picture, Scan, Scanner } from '../protocol/types.js';
import { askForSerial, openSerial } from '../protocol/serial.js';
import { hex } from '../protocol/bytes.js';
import { In, SnapiScanner, VENDOR } from '../protocol/snapi.js';
import { PartsMissing } from '../protocol/scan-parts.js';
import { SsiScanner } from '../protocol/ssi.js';
import { Secrets, Trace } from '../protocol/trace.js';
import { hex4, openHint, picked, usbLayout } from '../probe/device.js';
import { exportJson, nothing, type Found } from '../probe/record.js';
import { BUILD } from './build.js';
import { askForHid, askForUsb, knownHid, knownUsb, openBulk, openHid, speaksSnapi, supported } from '../protocol/web.js';

export interface LabState {
  scanner?: Scanner;
  busy: boolean;
  /** There is a trace to hand out. It stays after the scanner is gone. */
  traced: boolean;
  error?: string;
  /** Something to copy that goes with the error, such as a udev rule. */
  remedy?: string;
  /** The browser's list was closed without a choice. */
  unchosen?: boolean;
  /** A Zebra device that was chosen while in a USB mode other than SNAPI. */
  other?: HIDDevice;
  /** The browser would have to ask before the picture interface can be opened. */
  askPictures?: boolean;
  /** Attributes 533, 534, 535, 20004 and whatever pages have read since. */
  attributes: ReadonlyMap<number, Attribute>;
  /** Newest first, at most 500. */
  scans: readonly Scan[];
  /** Newest first, at most 12. */
  pictures: readonly Picture[];
}

/** Why there is a second list. */
export const ASKS_AGAIN = 'Chrome asks once more: pictures use a second USB interface';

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
  current.trace.note(error instanceof PartsMissing ? `${error.message}, code type ${error.codeType}` : messageOf(error));
  update({ error: messageOf(error), remedy: undefined, traced: true });
}
export function forgive(): void { update({ error: undefined, remedy: undefined }); }

interface Transfer { endpoint: number; bytes: number; start: string }

/** What went over the links and what was found out, over all connections since the page was opened. */
export interface Session {
  trace: Trace;
  secrets: Secrets;
  found: Found;
  link?: HidLink;
  /** What the picture interface sent, newest last. `came` is called for each. */
  transfers: { list: Transfer[]; came: () => void };
  /** What the person is asked to do right now, for the scans that come from it. */
  step: string;
}

const open = (): Session => ({
  trace: new Trace(), secrets: new Secrets(), transfers: { list: [], came: () => {} }, step: '',
  found: nothing({ agent: navigator.userAgent, platform: navigator.platform, supported: supported() }),
});
const sessions = { real: open(), simulated: open() };
let current = sessions.real;
export const session = () => current;

function record(link: HidLink): HidLink {
  current = link.simulated ? sessions.simulated : sessions.real;
  current.trace.note(`Connected: ${link.name}`);
  current.link = current.trace.wrap(link);
  return current.link;
}

function recordPictures(link: BulkLink): BulkLink {
  const { transfers, trace } = current;
  return {
    async read(endpoint) {
      const data = await link.read(endpoint);
      transfers.list.push({ endpoint, bytes: data.length, start: hex(data.subarray(0, 8), ' ') });
      if (transfers.list.length > 1000) transfers.list.shift();
      trace.add({ way: 'bulk', id: endpoint, data: data.slice(0, 40), note: `${data.length} bytes` });
      transfers.came();
      return data;
    },
    close: () => link.close(),
  };
}

function sawUsb(devices: USBDevice[]): void {
  const { found, secrets } = sessions.real;
  found.usb = devices.map(usbLayout);
  for (const { serialNumber } of devices) secrets.add(serialNumber ?? '');
}

/** All that is known, as a file. `mask` replaces the serial number and Bluetooth addresses that are known by x. */
export function traceJson(scans: boolean, mask: boolean): string {
  const { trace, secrets, found } = current;
  trace.learn(secrets);
  for (const attribute of state.attributes.values()) secrets.learn(attribute);
  const about = {
    build: BUILD, identity: IDENTITY.flatMap(id => state.attributes.get(id) ?? []),
    beepWay: state.scanner?.beepWay, beepWays: state.scanner?.beepWays,
  };
  return exportJson(found, trace, secrets, { mask, scans, about });
}

function noteScan({ codeType, codeName, data }: Scan): void {
  const { trace, found, step } = current;
  const long = data.length > 30 ? trace.lines.filter(line => line.way === 'in' && line.id === In.longScan).at(-1)?.data : undefined;
  found.scans.push({ step, codeType, codeName, length: data.length, ...(long && { counters: hex(long.subarray(0, 4), ' ') }) });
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
    noteScan(scan);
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
  const { trace } = current;
  scanner.on('close', () => {
    trace.note('Disconnected');
    if (state.scanner === scanner) update({ scanner: undefined });
  });
  update({ scanner, traced: trace.lines.length > 0, attributes: new Map(), pictures: [] });
  if (scanner.can.manage) remember((await scanner.getAttributes(IDENTITY)).values());
  void settlePhoto(scanner).catch(error => trace.note(`Photo mode of an earlier page: ${messageOf(error)}`));
  // A cradle takes the action for itself and stays quiet. The report for the beeper goes on to the scanner.
  const way = localStorage.getItem(beepKey()) ?? (cradle() ? 'report' : '');
  scanner.beepWay = scanner.beepWays.find(one => one === way) ?? scanner.beepWay;
}

/** A device that came while another connection was being made. */
let next: (() => Promise<Scanner | undefined>) | undefined;

/** For devices that come by themselves. The one in use stays. */
function arrive(find: () => Promise<Scanner | undefined>): void {
  if (state.busy) next = find;
  else if (!state.scanner) void start(find);
}

async function start(find: () => Promise<Scanner | undefined>): Promise<void> {
  if (state.busy) return;
  next = undefined;
  update({ busy: true, error: undefined, remedy: undefined, other: undefined, unchosen: false });
  try {
    const scanner = await find();
    if (scanner) await adopt(scanner);
  } catch (error) {
    fail(error);
  } finally {
    update({ busy: false });
  }
  void openPictures(false).catch(error => current.trace.note(`Picture interface: ${messageOf(error)}`));
  if (next) arrive(next);
}

async function snapi(device: HIDDevice | undefined): Promise<Scanner | undefined> {
  if (!device) return undefined;
  if (!speaksSnapi(device)) {
    update({ other: device });
    if (!location.hash.startsWith('#probe')) location.hash = 'scanner';
    return undefined;
  }
  // The same device opened twice would be shut by closing the first.
  await state.scanner?.close().catch(() => {});
  let link: HidLink;
  try {
    link = await openHid(device);
  } catch (error) {
    current = sessions.real;
    const hint = openHint(navigator.userAgent);
    fail(new Error(`Could not open: ${messageOf(error).replace(/\.$/, '')}${hint ? `. ${hint.text}` : ''}`));
    current.found.errors.push(`Open: ${messageOf(error)}`);
    update({ remedy: hint?.code });
    return undefined;
  }
  const scanner = new SnapiScanner(record(link));
  try {
    await scanner.begin();
  } catch (error) {
    fail(error);
  }
  return scanner.closed ? undefined : scanner;
}

export const connect = () => start(async () => {
  const devices = await askForHid();
  update({ unchosen: !devices.length });
  if (!devices.length) return undefined;
  sessions.real.found.hid = devices.map(picked);
  sawUsb(await knownUsb());
  return snapi(devices.find(speaksSnapi) ?? devices[0]);
});

/** The port that was chosen or is already allowed. Dropped on Disconnect, so that another can be chosen. */
let port: SerialPort | undefined;
let choosePort = false;

/** Asks only when no port is known yet. */
export async function serialPort(): Promise<SerialPort | undefined> {
  if (port?.connected === false) port = undefined;
  if (!port && !choosePort) {
    const known = await navigator.serial.getPorts();
    if (known.length === 1) port = known[0];
  }
  port ??= await askForSerial();
  if (!port) return undefined;
  choosePort = false;
  const { usbVendorId = 0, usbProductId = 0 } = port.getInfo();
  sessions.real.found.serial = [{ vendorId: hex4(usbVendorId), productId: hex4(usbProductId) }];
  return port;
}

async function serial(from: SerialPort): Promise<Scanner> {
  await state.scanner?.close().catch(() => {});
  const scanner = new SsiScanner(await openSerial(from));
  current = sessions.real;
  current.link = undefined;
  try {
    await scanner.begin();
  } catch (error) {
    fail(error);
  }
  return scanner;
}

export const connectSerial = () => start(async () => {
  const from = await serialPort();
  return from && serial(from);
});
/** Without a question, when the browser already knows the scanner. */
export const reconnect = () => start(async () => {
  const device = 'hid' in navigator ? await knownHid() : undefined;
  if (device) {
    sessions.real.found.hid = [picked(device)];
    return snapi(device);
  }
  const ports = 'serial' in navigator ? await navigator.serial.getPorts() : [];
  if (ports.length !== 1 || ports[0]!.getInfo().usbVendorId !== VENDOR) return undefined;
  port = ports[0]!;
  return serial(port);
});
export const simulate = () => start(async () => (await import('../sim/index.js')).simulatedScanner(record, recordPictures));
export async function disconnect(): Promise<void> {
  if (state.scanner?.protocol === 'ssi') {
    port = undefined;
    choosePort = true;
  }
  await state.scanner?.close().catch(fail);
}

// Plugged in again, or back after a change of the USB mode.
if ('hid' in navigator) {
  navigator.hid.addEventListener('connect', ({ device }) => {
    if (!speaksSnapi(device)) return;
    arrive(() => {
      sessions.real.found.hid = [picked(device)];
      return snapi(device);
    });
  });
}
if ('usb' in navigator) {
  navigator.usb.addEventListener('connect', ({ device }) => {
    if (device.vendorId === VENDOR) void openPictures(false).catch(error => current.trace.note(`Picture interface: ${messageOf(error)}`));
  });
}
if ('serial' in navigator) {
  navigator.serial.addEventListener('connect', event => {
    const came = event.target as SerialPort;
    if (came !== port && came.getInfo().usbVendorId !== VENDOR) return;
    arrive(() => {
      port = came;
      return serial(came);
    });
  });
}

let usb: USBDevice | undefined;

/** The USB side of the connected scanner, or of any Zebra device without one. Asks only when `ask` is set and none is allowed yet. */
export async function usbDevice(ask: boolean): Promise<USBDevice | undefined> {
  const productId = state.scanner && sessions.real.link?.productId;
  const known = await knownUsb(productId);
  const serialNumber = String(state.attributes.get(534)?.value ?? '').trim();
  let device = known.find(one => one === usb) ?? known.find(one => one.serialNumber && one.serialNumber === serialNumber) ?? (known.length === 1 ? known[0] : undefined);
  if (!device && ask) device = await askForUsb(productId);
  if (device) sawUsb([usb = device]);
  update({ askPictures: !device });
  return device;
}

let opening: Promise<unknown> = Promise.resolve();

/** Pictures come over a second interface of the same device. It is opened once and stays open for all pages. */
export function openPictures(ask: boolean): Promise<void> {
  const run = opening.then(async () => {
    const { scanner } = state;
    if (!(scanner instanceof SnapiScanner) || scanner.simulated || scanner.can.pictures || !('usb' in navigator)) return;
    const device = await usbDevice(ask);
    if (!device || scanner.closed) return;
    scanner.attachPictures(recordPictures(await openBulk(device)));
    update({});
  });
  opening = run.catch(() => {});
  return run;
}

export const connectPictures = () => openPictures(true).catch(fail);
