/** Photo mode with the real protocol code and the simulated scanner. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Photo, settlePhoto } from '../src/imager/photo.js';
import { signaturePicture } from '../src/imager/signature.js';
import { Out, SnapiScanner } from '../src/protocol/snapi.js';
import type { Picture } from '../src/protocol/types.js';
import { simulatedLinks, simulator } from '../src/sim/index.js';

const store = new Map<string, string>();
const sim = simulator();
const open: (() => Promise<void>)[] = [];

beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      return new Proxy({}, { get: (_, key) => key === 'getImageData' ? () => ({ data: new Uint8ClampedArray(4) }) : () => {}, set: () => true });
    }
    async convertToBlob() { return new Blob([new Uint8Array(40000).fill(0xff, 0, 1).fill(0xd8, 1, 2)]); }
  });
  sim.personality = 'camera';
  sim.fault({ noNotices: false, noVideo: false, keepMode: false });
});

afterEach(async () => {
  sim.hold(false);
  for (const close of open.splice(0)) await close();
  sim.personality = 'ds2278';
  vi.unstubAllGlobals();
});

const NAMES: Record<number, string> = { [Out.mode]: 'mode', [Out.trigger]: 'trigger', [Out.aim]: 'aim' };
const ONE = ['aim 1', 'mode 1', 'trigger 1', 'trigger 0', 'aim 0', 'mode 2'];
const rest = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Keeps the aim, trigger and mode reports in the order that they go out. */
async function connect() {
  const { hid, bulk } = simulatedLinks();
  const sent: string[] = [];
  const scanner = new SnapiScanner({
    ...hid,
    send: (id, data) => {
      if (NAMES[id]) sent.push(`${NAMES[id]} ${data[0]}`);
      return hid.send(id, data);
    },
  });
  scanner.attachPictures(bulk);
  open.push(() => scanner.close());
  const pictures: Picture[] = [];
  scanner.on('picture', picture => pictures.push(picture));
  scanner.on('scan', scan => pictures.push(signaturePicture(scan)!));
  const taken = () => pictures.filter(one => one.mode === 'image').length;
  const filmed = () => pictures.filter(one => one.mode === 'video').length;
  return { scanner, sent, pictures, taken, filmed };
}

async function photoMode(faults: Parameters<typeof sim.fault>[0] = {}) {
  sim.fault(faults);
  const one = await connect();
  const photo = new Photo(one.scanner);
  const way = await photo.enter();
  one.sent.length = 0;
  return { ...one, photo, way };
}

const back = (sent: string[]) => vi.waitFor(() => expect(sent.at(-1)).toBe('mode 2'));

test('it films only while the trigger is held, and the release takes one picture', async () => {
  const { sent, pictures, taken, filmed, photo } = await photoMode();
  await rest(150);
  expect(filmed()).toBe(0);
  sim.hold(true);
  await vi.waitFor(() => expect(filmed()).toBeGreaterThan(1));
  expect(sent).toEqual(['aim 1']);
  expect(photo.holding).toBe(true);
  sim.hold(false);
  await back(sent);
  expect(sent).toEqual(ONE);
  expect(taken()).toBe(1);
  expect(pictures.at(-1)!.data).toHaveLength(40000);
  await photo.leave();
  // The lamp of the last pull stays on for a moment.
  await vi.waitFor(() => expect(sim.state.now()).toMatchObject({ mode: 'barcode', aim: false }));
});

test('a short pull takes one picture, and pulls while it arrives in parts take none', async () => {
  const { sent, taken } = await photoMode({ drip: 2000 });
  sim.press();
  await vi.waitFor(() => expect(sent).toContain('trigger 1'));
  sim.hold(true);
  await rest(20);
  sim.hold(false);
  await back(sent);
  await rest(600);
  expect(sent).toEqual(ONE);
  expect(taken()).toBe(1);
  sent.length = 0;
  sim.press();
  await back(sent);
  expect(sent).toEqual(ONE);
  expect(taken()).toBe(2);
});

test('the button on the page films while it is down; cancelled, no picture comes', async () => {
  const { sent, taken, filmed, photo } = await photoMode();
  await photo.hold();
  await vi.waitFor(() => expect(filmed()).toBeGreaterThan(1));
  await photo.letGo(false);
  await rest(700);
  expect(sent).toEqual(['aim 1', 'trigger 1', 'trigger 0', 'aim 0', 'mode 2']);
  expect(taken()).toBe(0);
  sent.length = 0;
  await photo.hold();
  await photo.letGo(true);
  expect(sent).toEqual(['aim 1', 'trigger 1', 'trigger 0', ...ONE.slice(1)]);
  expect(taken()).toBe(1);
});

test('a scanner without notices of its mode takes one picture at the release', async () => {
  const { sent, taken, filmed } = await photoMode({ noNotices: true });
  sim.hold(true);
  await vi.waitFor(() => expect(filmed()).toBeGreaterThan(1));
  sim.hold(false);
  await back(sent);
  expect(sent).toEqual(ONE);
  expect(taken()).toBe(1);
});

test('a picture that comes as a scan is the picture of the pull', async () => {
  const { sent, taken } = await photoMode({ viaScan: true });
  sim.press();
  await back(sent);
  expect(sent).toEqual(ONE);
  expect(taken()).toBe(1);
}, 10_000);

test.each([false, true])('without video each pull takes one picture, notice first: %s', async noticeFirst => {
  const { sent, taken, way } = await photoMode({ noVideo: true });
  expect(way).toBe('image');
  for (const count of [1, 2]) {
    sim.fault({ noticeFirst, drip: 4000 });
    sim.press();
    await vi.waitFor(() => expect(taken()).toBe(count));
    await rest(200);
    expect(sim.state.now().mode).toBe('image');
  }
  expect(taken()).toBe(2);
  // A notice behind the picture ends the mode that was set at the picture.
  expect(sent).toEqual(new Array(noticeFirst ? 2 : 4).fill('mode 1'));
});

test('the button takes its picture although image mode has just passed its time limit', async () => {
  const { sent, taken, photo } = await photoMode({ noVideo: true, timeout: 50 });
  await vi.waitFor(() => expect(sim.state.now().mode).toBe('barcode'));
  await photo.letGo(true);
  expect(taken()).toBe(1);
  expect(sent.slice(0, 2)).toEqual(['mode 1', 'trigger 1']);
  expect(photo.active).toBe(true);
});

test('image mode that ends by its time limit is set again', async () => {
  const { sent, photo } = await photoMode({ noVideo: true, timeout: 100 });
  await vi.waitFor(() => expect(sent).toEqual(['mode 1']), { timeout: 4000 });
  expect(photo.active).toBe(true);
  expect(sim.state.now().mode).toBe('image');
});

test.each(['leaving', 'unplugging'])('%s while it is held takes no picture', async how => {
  const { sent, taken, filmed, photo } = await photoMode();
  sim.hold(true);
  await vi.waitFor(() => expect(filmed()).toBeGreaterThan(0));
  sent.length = 0;
  if (how === 'leaving') await photo.leave();
  else sim.unplug();
  sim.hold(false);
  await rest(300);
  expect(sent).toEqual(how === 'leaving' ? ['trigger 0', 'aim 0', 'mode 0'] : []);
  expect([taken(), photo.active]).toEqual([0, false]);
  expect(sim.state.now().mode).toBe('barcode');
});

test('a page that closed without leaving is put right by the next connection', async () => {
  const first = await photoMode({ keepMode: true });
  await first.scanner.close();
  expect(sim.state.now().mode).toBe('video');
  const { scanner, sent } = await connect();
  await settlePhoto(scanner);
  expect(sent).toEqual(['mode 0', 'trigger 0', 'aim 0']);
  expect(sim.state.now().mode).toBe('barcode');
});
