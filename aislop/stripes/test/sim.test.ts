import { beforeEach, expect, test, vi } from 'vitest';
import { SETTINGS } from '../src/data/catalogue.js';
import { Out, SnapiScanner, splitManagement } from '../src/protocol/snapi.js';
import { packetSizeRequest } from '../src/protocol/rsm.js';
import type { Picture, Scan } from '../src/protocol/types.js';
import { simulatedLinks, simulatedScanner, simulator } from '../src/sim/index.js';

/** The model from documents answers for itself. What the cradle does instead is in recorded.test.ts. */
beforeEach(() => { simulator().personality = 'documents'; });

const value = async (scanner: { getAttributes: SnapiScanner['getAttributes'] }, id: number) => (await scanner.getAttributes([id])).get(id)?.value;
const beeps = () => {
  const heard: number[] = [];
  const stop = simulator().state.on('beep', tones => heard.push(tones.length));
  return { heard, stop };
};

test('lists and reads everything in the catalogue with its default', async () => {
  const scanner = await simulatedScanner();
  expect(scanner.can).toEqual({ manage: true, control: true, pictures: true });
  const ids = await scanner.listAttributes();
  expect(ids).toEqual([...ids].sort((a, b) => a - b));
  const all = await scanner.getAttributes(ids);
  expect(all.size).toBe(ids.length);
  for (const setting of SETTINGS) {
    expect(all.get(setting.id)?.value).toBe(setting.type === 'string' ? String(setting.default ?? '') : Number(setting.default ?? 0));
  }
  expect(all.get(533)?.value).toBe('SIM-DOCS');
  expect(all.get(534)?.value).toMatch(/^SIM/);
  expect((await scanner.getAttributes([59999])).size).toBe(0);
  await scanner.close();
});

test('a value set without store is gone after a restart', async () => {
  const scanner = await simulatedScanner();
  await scanner.setAttribute({ id: 140, type: 'B', value: 2 }, false);
  await scanner.setAttribute({ id: 145, type: 'B', value: 2 }, true);
  expect(await value(scanner, 140)).toBe(2);
  simulator().restart();
  expect(await value(scanner, 140)).toBe(0);
  expect(await value(scanner, 145)).toBe(2);
  await expect(scanner.setAttribute({ id: 534, type: 'S', value: 'x' }, true)).rejects.toThrow('did not take');
  await scanner.close();
});

test('a long value goes out in many reports and comes back in pieces', async () => {
  const scanner = await simulatedScanner();
  const long = 'stripes '.repeat(80);
  await scanner.setAttribute({ id: 616, type: 'S', value: long }, false);
  expect(await value(scanner, 616)).toBe(long);
  await scanner.close();
});

test('actions beep and light, and an unknown one is refused', async () => {
  const scanner = await simulatedScanner();
  const { heard, stop } = beeps();
  await scanner.action(6000, 2);
  await scanner.action(6000, 47);
  await vi.waitFor(() => expect(simulator().state.now().leds.red).toBe(true));
  expect(heard).toEqual([3]);
  await scanner.action(6000, 48);
  await vi.waitFor(() => expect(simulator().state.now().leds.red).toBe(false));
  await expect(scanner.action(6000, 99)).rejects.toThrow('did not take');
  stop();
  await scanner.close();
});

test('short, multi-report and very long scans arrive whole and are acknowledged', async () => {
  const scanner = await simulatedScanner();
  const { heard, stop } = beeps();
  const scans: Scan[] = [];
  scanner.on('scan', scan => scans.push(scan));
  scanner.on('fault', error => expect.unreachable(error.message));
  const texts = ['4006381333931', 'a\x1db'.repeat(40), 'ü long '.repeat(100)];
  for (const text of texts) simulator().scan(text, 28);
  await new Promise(resolve => setTimeout(resolve, 700));
  expect(scans.map(scan => scan.text)).toEqual(texts);
  expect(heard).toEqual([1, 1, 1]);
  stop();
  await scanner.close();
});

test('a report that is not acknowledged is beeped', async () => {
  const { hid, bulk } = simulatedLinks();
  const { heard, stop } = beeps();
  simulator().scan('1', 3);
  await new Promise(resolve => setTimeout(resolve, 700));
  expect(heard).toHaveLength(2);
  stop();
  await hid.close();
  await bulk.close();
});

test('nothing is answered before the packet size', async () => {
  const { hid, bulk } = simulatedLinks();
  const ids: number[] = [];
  hid.onReport(id => ids.push(id));
  for (const report of splitManagement(Uint8Array.from([0, 6, 1, 0, 0, 0]))) await hid.send(Out.manage, report);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(ids).toEqual([0x21]);
  for (const report of splitManagement(packetSizeRequest())) await hid.send(Out.manage, report);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(ids).toContain(0x27);
  await hid.close();
  await bulk.close();
});

test('asleep and out of range are silent', async () => {
  const { hid, bulk } = simulatedLinks();
  const scanner = new SnapiScanner(hid, 30);
  await scanner.begin();
  simulator().asleep(true);
  await expect(value(scanner, 140)).rejects.toThrow('did not answer');
  simulator().press();
  expect(await value(scanner, 140)).toBe(0);
  simulator().outOfRange(true);
  await expect(value(scanner, 140)).rejects.toThrow('did not answer');
  expect(simulator().state.now().inCradle).toBe(false);
  simulator().inCradle(true);
  expect(await value(scanner, 25000)).toBe(1);
  await scanner.close();
  await bulk.close();
});

test('a model without pictures refuses their modes; the one from documents sends pictures and films', async () => {
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      return new Proxy({}, { get: (_, key) => key === 'getImageData' ? () => ({ data: new Uint8ClampedArray(4) }) : () => {}, set: () => true });
    }
    async convertToBlob() { return new Blob([new Uint8Array(40000).fill(0xff, 0, 1).fill(0xd8, 1, 2)]); }
  });
  simulator().fault({ noPictures: true });
  let scanner = await simulatedScanner();
  await expect(scanner.mode('image')).rejects.toThrow('does not support');
  await expect(scanner.mode('video')).rejects.toThrow('does not support');
  await scanner.close();

  simulator().fault({ noPictures: false });
  scanner = await simulatedScanner();
  const pictures: Picture[] = [];
  scanner.on('picture', picture => pictures.push(picture));
  await scanner.mode('image');
  await scanner.trigger(true);
  await scanner.trigger(false);
  await vi.waitFor(() => expect(pictures).toHaveLength(1));
  await vi.waitFor(() => expect(simulator().state.now().mode).toBe('barcode'));
  expect(pictures[0]).toMatchObject({ mode: 'image', format: 'jpeg' });
  expect(pictures[0]!.data).toHaveLength(40000);
  await scanner.mode('video');
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(pictures.filter(one => one.mode === 'video')).toHaveLength(0);
  await scanner.trigger(true);
  await vi.waitFor(() => expect(pictures.filter(one => one.mode === 'video').length).toBeGreaterThan(2), { timeout: 2000 });
  await scanner.trigger(false);
  await vi.waitFor(() => expect(simulator().state.now().mode).toBe('barcode'));
  const frames = pictures.filter(one => one.mode === 'video').length;
  await new Promise(resolve => setTimeout(resolve, 250));
  expect(pictures.filter(one => one.mode === 'video').length).toBe(frames);
  await scanner.close();
  expect(simulator().state.now().mode).toBe('barcode');
  vi.unstubAllGlobals();
});

test.each([false, true])('a captured picture arrives whole, high counter byte first: %s', async highFirst => {
  const sim = simulator();
  sim.fault({ highFirst });
  const scanner = await simulatedScanner();
  const heard = new Promise<Scan>(resolve => scanner.on('scan', resolve));
  sim.scan('x'.repeat(9000), 105);
  expect((await heard).data).toHaveLength(9000);
  sim.fault({ highFirst: false });
  await scanner.close();
});

test('a way that is accepted without a sound leaves the others', async () => {
  const sim = simulator();
  sim.fault({ quiet: ['action', 'wide'] });
  const scanner = await simulatedScanner();
  const beeps: number[] = [];
  const stop = sim.state.on('beep', tones => beeps.push(tones.length));
  expect(scanner.beepWays).toEqual(['action', 'wide', 'report']);
  for (const [index, way] of scanner.beepWays.entries()) await scanner.beep(way, index);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(beeps).toEqual([3]);
  stop();
  sim.fault({ quiet: [] });
  await scanner.close();
});
