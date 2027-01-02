/** Image mode with the real protocol code and the simulated scanner. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Photo } from '../src/imager/photo.js';
import { SnapiScanner } from '../src/protocol/snapi.js';
import type { Picture, Scan } from '../src/protocol/types.js';
import { simulatedLinks, simulator } from '../src/sim/index.js';

const sim = simulator();
const open: (() => Promise<void>)[] = [];

beforeEach(() => {
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      return new Proxy({}, { get: (_, key) => key === 'getImageData' ? () => ({ data: new Uint8ClampedArray(4) }) : () => {}, set: () => true });
    }
    async convertToBlob() { return new Blob([new Uint8Array(40000).fill(0xff, 0, 1).fill(0xd8, 1, 2)]); }
  });
});

afterEach(async () => {
  sim.hold(false);
  sim.asleep(false);
  for (const close of open.splice(0)) await close();
  sim.personality = 'cradle';
  sim.fault({ noPictures: false, timeout: undefined });
  vi.unstubAllGlobals();
});

async function connect() {
  const { hid, bulk } = simulatedLinks();
  const scanner = new SnapiScanner(hid);
  scanner.attachPictures(bulk);
  const pictures: Picture[] = [];
  const scans: Scan[] = [];
  scanner.on('picture', picture => pictures.push(picture));
  scanner.on('scan', scan => scans.push(scan));
  const photo = new Photo(scanner, { behindCradle: () => sim.personality === 'cradle' });
  open.push(async () => { await photo.leave(); await scanner.close(); });
  return { scanner, photo, pictures, scans };
}

const ready = (photo: Photo) => vi.waitFor(() => expect(photo.snapshot()).toMatchObject({ ready: true, taking: false }), { timeout: 4000 });

test.each(['cradle', 'documents'] as const)('each pull sends one picture and no scan, and switched off it reads barcodes: %s', async kind => {
  sim.personality = kind;
  const { photo, pictures, scans } = await connect();
  await photo.enter();
  for (const count of [1, 2]) {
    await ready(photo);
    await vi.waitFor(() => expect(sim.state.now().mode).toBe('image'));
    if (count === 1) sim.press();
    else sim.scan('4006381333931', 11);
    await vi.waitFor(() => expect(pictures).toHaveLength(count), { timeout: 2000 });
    // The scanner leaves the mode behind the picture, and the page sets it again.
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  await ready(photo);
  void photo.take();
  await vi.waitFor(() => expect(pictures).toHaveLength(3), { timeout: 2000 });
  expect(scans).toEqual([]);
  await photo.leave();
  await vi.waitFor(() => expect(sim.state.now().mode).toBe('barcode'));
  sim.scan('4006381333931', 11);
  await vi.waitFor(() => expect(scans.map(({ text }) => text)).toEqual(['4006381333931']));
  expect(pictures).toHaveLength(3);
});

test('a scanner that sleeps behind its cradle is in image mode after it wakes', async () => {
  sim.asleep(true);
  const { photo } = await connect();
  await photo.enter();
  expect(photo.snapshot()).toMatchObject({ on: true, ready: false });
  sim.press();
  await ready(photo);
  expect(sim.state.now().mode).toBe('image');
});

test('past its time limit image mode is set again', async () => {
  sim.fault({ timeout: 300 });
  const { photo } = await connect();
  await photo.enter();
  await ready(photo);
  await vi.waitFor(() => expect(sim.state.now().mode).toBe('barcode'));
  await vi.waitFor(() => expect(sim.state.now().mode).toBe('image'));
  expect(photo.active).toBe(true);
});

test('a picture in many small transfers is one picture', async () => {
  sim.fault({ drip: 2000 });
  const { photo, pictures } = await connect();
  await photo.enter();
  await ready(photo);
  sim.press();
  await vi.waitFor(() => expect(pictures).toHaveLength(1), { timeout: 2000 });
  expect(pictures[0]!.data).toHaveLength(40000);
});

test('a model that refuses says so', async () => {
  sim.fault({ noPictures: true });
  const { photo } = await connect();
  await expect(photo.enter()).rejects.toThrow('does not support');
  expect(photo.active).toBe(false);
});
