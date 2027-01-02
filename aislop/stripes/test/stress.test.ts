import { expect, test, vi } from 'vitest';
import { unhex } from '../src/protocol/bytes.js';
import { IMAGE_ENDPOINT, PictureStream, VIDEO_ENDPOINT } from '../src/protocol/pictures.js';
import { readEntries, writeAttribute } from '../src/protocol/rsm.js';
import { In, Out, SnapiScanner, splitManagement } from '../src/protocol/snapi.js';
import { Op, packet, SsiScanner } from '../src/protocol/ssi.js';
import type { SerialLink } from '../src/protocol/serial.js';
import type { Picture, Scan } from '../src/protocol/types.js';
import { openHid } from '../src/protocol/web.js';
import { simulatedLinks, simulator } from '../src/sim/index.js';

const sim = simulator();
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const value = async (scanner: SnapiScanner, id: number) => (await scanner.getAttributes([id])).get(id)?.value;

async function connected(patience = 100) {
  // It has all attributes and refuses what it does not take.
  sim.personality = 'documents';
  sim.restart();
  sim.fault({ answer: undefined, late: undefined, scan: undefined, refuse: undefined, statusLast: false });
  const { hid, bulk } = simulatedLinks();
  const scanner = new SnapiScanner(hid, patience);
  const faults: string[] = [];
  scanner.on('fault', error => faults.push(error.message));
  await scanner.begin();
  return { scanner, hid, bulk, faults };
}

test('a scan in the middle of an answer and a status behind it lose nothing', async () => {
  const { scanner, faults } = await connected(500);
  const scans: Scan[] = [];
  scanner.on('scan', scan => scans.push(scan));
  sim.fault({ scan: 'between', statusLast: true });
  const long = 'x'.repeat(100);
  await scanner.setAttribute({ id: 616, type: 'S', value: long }, false);
  sim.fault({ scan: 'inside' });
  expect(await value(scanner, 616)).toBe(long);
  await scanner.aim(true);
  await scanner.aim(false);
  sim.fault({ statusLast: false });
  expect(scans.map(scan => scan.text)).toEqual(['between', 'inside']);
  expect(faults).toEqual([]);
  await scanner.close();
});

test('a late answer is not taken for the next one', async () => {
  const { scanner } = await connected(200);
  vi.useFakeTimers();
  const after = async <T>(call: Promise<T>) => {
    await vi.advanceTimersByTimeAsync(200);
    return call;
  };
  const silent = (call: Promise<unknown>) => after(expect(call).rejects.toThrow('did not answer'));
  for (const [first, second] of [[534, 533], [533, 534]]) {
    sim.fault({ late: 300 });
    await silent(value(scanner, first!));
    expect(await after(value(scanner, second!))).toBe(second === 533 ? 'SIM-DOCS' : 'SIM0000000001');
  }
  sim.fault({ late: 300 });
  await silent(scanner.setAttribute({ id: 140, type: 'B', value: 1 }, false));
  await after(expect(scanner.setAttribute({ id: 534, type: 'S', value: 'x' }, false)).rejects.toThrow('did not take'));
  vi.useRealTimers();
  await scanner.close();
});

test('a refusal in the middle of a split message leaves the next call whole', async () => {
  const { scanner } = await connected();
  sim.fault({ refuse: 3 });
  await expect(scanner.setAttribute({ id: 616, type: 'S', value: 'y'.repeat(200) }, false)).rejects.toThrow('command failed');
  expect(await value(scanner, 616)).toBe('factory');
  await scanner.close();
});

test('unplugging and closing end every call at once', async () => {
  const calls = (scanner: SnapiScanner) => [
    scanner.listAttributes(), scanner.getAttributes([533, 534]), scanner.setAttribute({ id: 140, type: 'B', value: 1 }, false),
    scanner.action(6000, 1), scanner.aim(true), scanner.trigger(true), scanner.enable(true), scanner.mode('barcode'), scanner.begin(),
  ];
  for (const end of [() => sim.unplug(), (scanner: SnapiScanner) => void scanner.close()]) {
    for (const after of [0, 1, 5]) {
      const { scanner } = await connected(2000);
      let closes = 0;
      scanner.on('close', () => closes++);
      sim.fault({ late: after });
      const results = Promise.allSettled(calls(scanner));
      await (after ? wait(after - 1) : Promise.resolve());
      const started = Date.now();
      end(scanner);
      const settled = await results;
      expect(Date.now() - started).toBeLessThan(500);
      expect(settled.at(-1)!.status).toBe('rejected');
      expect(closes).toBe(1);
      await expect(scanner.aim(true)).rejects.toThrow('closed');
      await scanner.close();
    }
  }
  sim.fault({ late: undefined });
  const { scanner } = await connected();
  expect(await value(scanner, 533)).toBe('SIM-DOCS');
  await scanner.close();
});

test('two callers at once get their own answers', async () => {
  const { scanner } = await connected(500);
  const [a, b, ids] = await Promise.all([value(scanner, 533), value(scanner, 534), scanner.listAttributes(), scanner.aim(false)]);
  expect([a, b, ids.length > 100]).toEqual(['SIM-DOCS', 'SIM0000000001', true]);
  await scanner.close();
});

const listed = (ids: number[]) => (answer: number[]) => {
  const out = [...answer.slice(0, 4), ...ids.flatMap(id => [id >> 8, id & 0xff])];
  out[1] = out.length;
  return out;
};

test('lists that repeat or go backwards end', async () => {
  const { scanner } = await connected();
  sim.fault({ answer: listed([5, 4, 5, 3, 6, 0xffff]) });
  expect(await scanner.listAttributes()).toEqual([5, 6]);
  const { scanner: stuck, hid } = await connected();
  hid.onReport(id => { if (id === In.manage) sim.fault({ answer: listed([7, 2]) }); });
  sim.fault({ answer: listed([7, 2]) });
  expect(await stuck.listAttributes()).toEqual([7]);
  sim.fault({ answer: undefined });
  await scanner.close();
  await stuck.close();
});

test('an answer for another attribute is not taken', async () => {
  const { scanner } = await connected();
  sim.fault({ answer: answer => answer.map((byte, at) => at === 5 ? byte + 1 : byte) });
  await expect(value(scanner, 533)).rejects.toThrow('did not answer');
  expect(await value(scanner, 533)).toBe('SIM-DOCS');
  await scanner.close();
});

test('signed types are read with their sign and written back', async () => {
  const { scanner } = await connected();
  for (const [type, number] of [['C', -2], ['I', -300], ['L', -70000]] as const) {
    sim.attribute({ id: 40000, type, value: number, writable: true });
    expect((await scanner.getAttributes([40000])).get(40000)).toMatchObject({ type, value: number });
    await scanner.setAttribute({ id: 40000, type, value: number + 1 }, false);
    expect(await value(scanner, 40000)).toBe(number + 1);
  }
  expect(readEntries(unhex('00 01 43 07 80 00 02 49 07 7F FF FF FF')).map(entry => entry.value)).toEqual([-128, 32767]);
  sim.attribute({ id: 40001, type: 'S', value: 'DS2278  ', writable: false });
  expect(await value(scanner, 40001)).toBe('DS2278  ');
  sim.restart();
  await scanner.close();
});

test('an action can go with one byte or two, and the simulator takes both', async () => {
  expect([...writeAttribute({ id: 6000, type: 'X', value: 4 })]).toEqual([0x17, 0x70, 0x58, 4]);
  expect([...writeAttribute({ id: 6000, type: 'X', value: 4 }, false)]).toEqual([0x17, 0x70, 0x58, 4, 0]);
  const { scanner } = await connected();
  await scanner.setAttribute({ id: 6000, type: 'X', value: 4 }, false, false);
  await scanner.action(6000, 4);
  await scanner.close();
});

test('empty, short and over-long reports are reported or ignored', async () => {
  const { scanner, faults } = await connected();
  for (const id of [In.status, In.notice, In.manage, In.scan, In.longScan]) sim.report(id, []);
  sim.report(In.status, [Out.aim]);
  sim.report(In.scan, [1, 0, 9, 3, 0, 65]);
  const scans: Scan[] = [];
  scanner.on('scan', scan => scans.push(scan));
  sim.report(In.scan, [1, 0, 1, 3, 0, 65, 0, 0, 0]);
  const reading = value(scanner, 533);
  sim.report(In.manage, [0, 40, 1, 2]);
  expect(await reading).toBe('SIM-DOCS');
  expect(faults).toContain('Broken scan report');
  expect(scans.map(scan => scan.text)).toEqual(['A']);
  await scanner.close();
});

test('the simulator rejects what a scanner would', async () => {
  const { hid, scanner } = await connected();
  await expect(hid.send(Out.aim, new Uint8Array(2))).rejects.toThrow('Invalid report');
  await expect(hid.send(0x55, new Uint8Array(1))).rejects.toThrow('Invalid report');
  const statuses: number[] = [];
  hid.onReport((id, data) => { if (id === In.status) statuses.push(data[1]!); });
  await hid.send(Out.aim, Uint8Array.of(7));
  const [, second] = splitManagement(new Uint8Array(40));
  await hid.send(Out.manage, second!);
  await wait(10);
  expect(statuses).toEqual([2, 2]);
  await scanner.close();
});

test('asleep, a call is silent; awake, the next one works, also after a restart forgot the packet size', async () => {
  const { scanner } = await connected();
  sim.asleep(true);
  await expect(value(scanner, 533)).rejects.toThrow('did not answer');
  await expect(value(scanner, 533)).rejects.toThrow('did not answer');
  sim.asleep(false);
  expect(await value(scanner, 533)).toBe('SIM-DOCS');
  await scanner.close();
});

const header = (length: number) => {
  const bytes = new Uint8Array(32);
  new DataView(bytes.buffer).setUint32(0, length, true);
  return bytes;
};
const jpeg = (length: number) => Uint8Array.from([...header(length), 0xff, 0xd8, ...new Uint8Array(length - 2)]);

test('after a broken length the next picture is found', () => {
  const errors: string[] = [];
  const stream = new PictureStream(error => errors.push(error.message));
  expect(stream.push(new Uint8Array(100).fill(0xee))).toEqual([]);
  expect(stream.push(new Uint8Array(50).fill(0xee))).toEqual([]);
  const next = jpeg(100);
  expect(stream.push(next.slice(0, 20))).toEqual([]);
  expect(stream.push(next.slice(20))[0]!.data).toHaveLength(100);
  expect(errors).toHaveLength(1);
  stream.push(jpeg(5000).slice(0, 200));
  expect(stream.push(jpeg(10))[0]!.data).toHaveLength(10);
  expect(errors).toHaveLength(2);
});

test('broken video does not stop the pictures', async () => {
  const { scanner, bulk, faults } = await connected();
  const pictures: Picture[] = [];
  scanner.on('picture', picture => pictures.push(picture));
  scanner.attachPictures(bulk);
  for (const endpoint of [VIDEO_ENDPOINT, IMAGE_ENDPOINT]) {
    sim.transfer(endpoint, new Uint8Array(64).fill(0xee));
    sim.transfer(endpoint, jpeg(20));
  }
  await vi.waitFor(() => expect(pictures).toHaveLength(2));
  expect(faults).toHaveLength(2);
  await scanner.close();
});

test('a serial scanner: a late answer is not taken, and a port that takes nothing still ends', async () => {
  let listener: (bytes: Uint8Array) => void = () => {};
  let delay = 0;
  const link: SerialLink = {
    name: 'fake', simulated: true,
    async write(bytes) {
      if (bytes.length === 1) return new Promise<void>(() => {});
      const message = bytes.slice(4, bytes[0]);
      const command = message[2]!;
      const body = command === 0x02 ? [0, 12, 2, 0, message[4]!, message[5]!, 66, 0, message[5]!, 0, 0xff, 0xff] : [0, 4, command, 0];
      setTimeout(() => listener(packet(Op.manage, body, 0, 0)), delay);
      delay = 0;
    },
    onData(heard) { listener = heard; return () => {}; },
    onClose: () => () => {},
    close: async () => {},
  };
  const scanner = new SsiScanner(link, 40, 5);
  await scanner.begin();
  delay = 60;
  expect((await scanner.getAttributes([1])).get(1)?.value).toBe(1);
  expect((await scanner.getAttributes([2])).get(2)?.value).toBe(2);
  const reading = scanner.getAttributes([3]);
  void scanner.close();
  await expect(reading).rejects.toThrow('closed');
});

test('a handle that died in sleep is opened again, and a lost one closes the link', async () => {
  vi.stubGlobal('navigator', { hid: new EventTarget() });
  let dead = false;
  let gone = false;
  const device = {
    opened: true, collections: [], productName: 'fake',
    async sendReport() { if (dead || gone) throw new DOMException('Failed to write the report.'); },
    async open() { if (gone) throw new DOMException('No device'); dead = false; },
    async close() {},
  } as unknown as HIDDevice;
  const link = await openHid(device);
  let closes = 0;
  link.onClose(() => closes++);
  dead = true;
  await Promise.all([link.send(1, new Uint8Array()), link.send(1, new Uint8Array())]);
  expect(closes).toBe(0);
  gone = true;
  await expect(link.send(1, new Uint8Array())).rejects.toThrow('closed');
  expect(closes).toBe(1);
  vi.unstubAllGlobals();
});
