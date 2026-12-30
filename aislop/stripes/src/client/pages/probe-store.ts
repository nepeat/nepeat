/** What the probe page is doing. Kept outside the page, so that a run goes on when another page is open. */
import { useEffect, useState } from 'preact/hooks';
import { lookBehind, inTime, message, read, readEverything, type Context, type Reading } from '../../probe/checks.js';
import { hex4 } from '../../probe/device.js';
import { STATES } from '../../probe/record.js';
import { SnapiScanner, VENDOR } from '../../protocol/snapi.js';
import { Refused } from '../../protocol/types.js';
import { askForUsb } from '../../protocol/web.js';
import { attachPictures, fail, forgive, lab, remember, sawUsb, session } from '../lab.js';

export interface ProbeState {
  busy: string;
  current: string;
  progress?: [done: number, all: number];
  /** Object URL of the last picture that was tried. */
  picture?: string;
}

let state: ProbeState = { busy: '', current: STATES[0] };
const listeners = new Set<() => void>();

function update(change: Partial<ProbeState> = {}): void {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}

export function useProbe(): ProbeState {
  const [current, show] = useState(state);
  useEffect(() => {
    const changed = () => show(state);
    changed();
    listeners.add(changed);
    return () => void listeners.delete(changed);
  }, []);
  return current;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function context(): Context | undefined {
  const { scanner } = lab();
  const { link, trace, secrets } = session();
  return scanner instanceof SnapiScanner && link ? { scanner, link, trace, secrets, changed: update } : undefined;
}

/** One thing at a time. */
async function run(name: string, work: () => Promise<void>): Promise<void> {
  if (state.busy) return;
  update({ busy: name });
  forgive();
  try {
    await work();
  } catch (error) {
    session().found.errors.push(`${name}: ${message(error)}`);
    fail(error);
  } finally {
    update({ busy: '' });
  }
}

export const readAs = (name: string) => run(name, async () => {
  const at = context();
  if (!at) return;
  const reading: Reading = { at: new Date().toISOString(), checks: [] };
  session().found.readings[name] = reading;
  update({ current: name });
  at.trace.note(`Reading: ${name}`);
  await read(at, reading);
  if (lab().scanner === at.scanner) remember(reading.checks.flatMap(({ attribute }) => attribute ?? []));
});

/** Adds to the reading that is shown. */
const extend = (name: string, work: (at: Context, reading: Reading) => Promise<void>) => run(name, async () => {
  const at = context();
  const reading = session().found.readings[state.current];
  if (at && reading) await work(at, reading);
});

export const everything = () => extend('Read everything', (at, reading) =>
  readEverything(at, reading, (done, all) => update({ progress: [done, all] })).finally(() => update({ progress: undefined })));
export const behind = () => extend('Look behind the cradle', lookBehind);

/** What a refusal says goes next to the button, so it is no fault of the page. */
export const act = (name: string, work: (scanner: SnapiScanner) => Promise<void>) => run(name, async () => {
  const at = context();
  if (!at) return;
  const { actions } = session().found;
  at.trace.note(name);
  try {
    await work(at.scanner);
    actions.push({ name, result: 'done' });
  } catch (error) {
    at.trace.note(`${name}: ${message(error)}`);
    actions.push({ name, result: message(error) });
  }
});

export async function held(on: () => Promise<void>, off: () => Promise<void>, ms: number): Promise<void> {
  await on();
  try {
    await sleep(ms);
  } finally {
    await off();
  }
}

export function answer(name: string, value: 'did' | 'did not'): void {
  session().found.watched[name] = value;
  update();
}

/** Only looks at the port. Connecting over it is up to the button at the top. */
export const serial = () => run('Serial port', async () => {
  const port = await navigator.serial.requestPort({ filters: [{ usbVendorId: VENDOR }] });
  const { usbVendorId = 0, usbProductId = 0 } = port.getInfo();
  session().found.serial.push({ vendorId: hex4(usbVendorId), productId: hex4(usbProductId) });
});

export const tryPicture = () => run('Try a picture', async () => {
  const { found, trace, transfers } = session();
  const result: Record<string, unknown> = { at: new Date().toISOString() };
  found.pictures.push(result);
  update({ picture: undefined });
  const note = async (name: string, work: () => Promise<void>) => {
    try {
      await work();
      result[name] = 'done';
    } catch (error) {
      result[name] = error instanceof Refused ? `refused, status ${error.status}` : message(error);
    }
  };
  const scanner = context()?.scanner;
  if (!scanner?.simulated) {
    let device: USBDevice | undefined;
    await note('usb', async () => { device = await askForUsb(); });
    if (!device) return;
    sawUsb([device]);
    if (!scanner) return;
    if (!scanner.can.pictures) await note('open', () => attachPictures(device!));
    if (!scanner.can.pictures) return;
  }
  transfers.list.length = 0;
  const stop = scanner.on('picture', ({ format, header, data }) => {
    result.picture = { format, bytes: data.length, header: header.slice() };
    update({ picture: URL.createObjectURL(new Blob([data.slice()], { type: `image/${format}` })) });
    transfers.came();
  });
  try {
    trace.note('Picture');
    await note('image mode', () => scanner.mode('image'));
    const first = new Promise<void>(resolve => { transfers.came = resolve; });
    await note('trigger', () => scanner.trigger(true));
    await inTime(first, 'picture', 8000).catch(() => {});
    for (let waited = 0; waited < 8000 && transfers.list.length && !result.picture; waited += 200) await sleep(200);
  } finally {
    await note('release', () => scanner.trigger(false));
    await note('barcode mode', () => scanner.mode('barcode'));
    stop();
    transfers.came = () => {};
    result.transfers = transfers.list.slice(0, 50);
    result.received = transfers.list.reduce((sum, one) => sum + one.bytes, 0);
  }
});
