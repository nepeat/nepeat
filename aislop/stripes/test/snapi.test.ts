import { expect, test } from 'vitest';
import { unhex } from '../src/protocol/bytes.js';
import { getRequest, packetSizeRequest, readEntries, response } from '../src/protocol/rsm.js';
import { readPart, ScanParts } from '../src/protocol/scan-parts.js';
import { In, Out, SnapiScanner, splitManagement } from '../src/protocol/snapi.js';
import type { HidLink, Scan } from '../src/protocol/types.js';

function fakeLink(answer: (id: number, data: Uint8Array, reply: (id: number, data: number[]) => void) => void) {
  const sent: [number, Uint8Array][] = [];
  let listener: (id: number, data: Uint8Array) => void = () => {};
  const reply = (id: number, data: number[]) => queueMicrotask(() => listener(id, Uint8Array.from(data)));
  const link: HidLink = {
    name: 'fake', vendorId: 0x05e0, productId: 0x1900, simulated: true, outputSize: () => undefined,
    async send(id, data) { sent.push([id, data]); answer(id, data, reply); },
    feature: async () => new Uint8Array(),
    onReport(heard) { listener = heard; return () => {}; },
    onClose: () => () => {},
    close: async () => {},
  };
  return { link, sent, reply };
}

test('the documented management example of the DS2278 guide is read', () => {
  expect([...packetSizeRequest(0xffff)]).toEqual([...unhex('00 06 20 00 FF FF')]);
  const answer = response(unhex('00 1D 02 00 27 4D 41 01 42 00 0E 00 00 00 00 01 03 02 03 03 03 04 03 05 03 06 03 FF FF'));
  expect(readEntries(answer.payload)).toEqual([{ id: 10061, type: 'A', element: 'B', size: 14, got: 14, value: [0, 0, 1, 3, 2, 3, 3, 3, 4, 3, 5, 3, 6, 3] }]);
});

test('management messages are split like the open implementations do', () => {
  const [only] = splitManagement(getRequest([534]));
  expect([...only!.slice(0, 9)]).toEqual([0x40, 0, 6, 0, 6, 2, 0, 0x02, 0x16]);
  expect(only).toHaveLength(31);
  expect(splitManagement(new Uint8Array(60)).map(report => report[0])).toEqual([0xc0, 0x80, 0x00]);
});

const parts = (count: number, { from = 0, little = false } = {}) => Array.from({ length: count }, (_, i) => {
  const word = (value: number) => little ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff];
  return readPart(In.longScan, Uint8Array.from([...word(count), ...word(i + from), i === count - 1 ? 1 : 2, 28, 0, i & 0xff, ...(i === count - 1 ? [] : [i >> 8])]));
});
const joined = (list: ReturnType<typeof parts>) => {
  const all = new ScanParts();
  return list.flatMap(part => all.push(part).data ?? []);
};

test.each([2, 255, 256, 257, 300, 700])('a scan of %i parts is joined in every way it may be counted', count => {
  const [whole] = joined(parts(count));
  expect(whole).toHaveLength(count * 2 - 1);
  for (const little of [false, true]) for (const from of [0, 1]) {
    const list = parts(count, { little, from });
    expect(joined(list)).toEqual([whole]);
    expect(joined([...list].reverse())).toEqual([whole]);
    expect(joined(list.flatMap((part, i) => i % 3 ? [part] : [part, part]).slice(0, count + Math.ceil(count / 3)))).toEqual([whole]);
  }
});

test('parts that never complete are kept, and a new scan starts clean', () => {
  const all = new ScanParts();
  const list = parts(300, { little: true });
  for (const part of list) if (part !== list[7]) expect(all.push(part)).toEqual({});
  const { data, before } = all.push(readPart(In.scan, Uint8Array.of(1, 0, 2, 3, 0, 104, 105)));
  expect(data).toEqual(Uint8Array.of(104, 105));
  expect(before?.missing).toMatchObject({ count: 300, codeType: 28, message: 'Part of a scan is missing: 299 of 300 came' });
  expect(before?.missing?.reports).toHaveLength(299);
  expect(all.waiting).toBe(false);
});

/** A signature of so many bytes, cut into reports by `head`. */
function signature(size: number, room: number, id: number, head: (count: number, index: number) => number[]) {
  const data = Uint8Array.from([1, 8, 0, 0, size >> 8, size & 0xff, ...Array.from({ length: size }, (_, i) => i * 7 >> 3 & 0xff)]);
  const count = Math.ceil(data.length / room);
  const list = Array.from({ length: count }, (_, i) => {
    const part = data.subarray(i * room, (i + 1) * room);
    return readPart(id, Uint8Array.from([...head(count, i), part.length, 105, 0, ...part]));
  });
  return { data, list };
}

test.each([
  ['an empty 4:1 box', 1800], ['a drawing in a 1:1 box', 24000],
])('%s arrives whole however the parts are counted', (_, size) => {
  const ways = [
    signature(size, 24, In.longScan, (count, i) => [count >> 8, count & 0xff, i >> 8, i & 0xff]),
    signature(size, 24, In.longScan, (count, i) => [count & 0xff, count >> 8, i & 0xff, i >> 8]),
    signature(size, 24, In.longScan, (count, i) => [count & 0xff, count >> 8, i + 1 & 0xff, i + 1 >> 8]),
    signature(size, 26, In.scan, (count, i) => [count & 0xff, i & 0xff]),
    signature(size, 26, In.scan, (count, i) => [Math.min(count, 255), i & 0xff]),
    signature(size, 26, In.scan, (count, i) => [count - i & 0xff, i & 0xff]),
  ];
  for (const { data, list } of ways) {
    expect(joined(list)).toEqual([data]);
    expect(joined(list.flatMap(part => [part, part]))[0]).toEqual(data);
  }
});

test('a long report with only one part is a scan once nothing follows', () => {
  const all = new ScanParts();
  expect(all.push(parts(1, { little: true })[0]!)).toEqual({});
  expect(all.give()?.data).toHaveLength(1);
});

test('a last part that is sent again is no new scan', () => {
  const all = new ScanParts();
  const list = parts(3);
  for (const part of list) all.push(part);
  expect(all.push(list[2]!)).toEqual({});
  expect(all.give()).toBeUndefined();
});

test('a sound goes out as Zebra\'s software sends it', async () => {
  const { link, sent } = fakeLink((id, data, reply) => {
    if (id === Out.manage) { reply(In.status, [id, 1, 0]); reply(In.manage, [0, 4, 0, 4, data[5]!, 0]); }
    if (id === Out.beep) reply(In.status, [id, 1, 0]);
  });
  const scanner = new SnapiScanner(link);
  await scanner.action(6000, 21);
  expect([...sent[0]![1].slice(0, 12)]).toEqual([...unhex('40 00 08 00 08 05 00 17 70 58 15 00')]);
  scanner.beepWay = 'report';
  await scanner.action(6000, 2);
  expect(sent.at(-1)).toEqual([Out.beep, Uint8Array.of(2)]);
  await scanner.action(6000, 43);
  expect(sent.at(-2)![0]).toBe(Out.manage);
});

test('a scan in two reports is joined and each report is acknowledged', async () => {
  const { link, sent, reply } = fakeLink(() => {});
  const scanner = new SnapiScanner(link);
  const heard = new Promise<Scan>(resolve => scanner.on('scan', resolve));
  reply(In.scan, [2, 0, 2, 28, 0, 104, 105]);
  reply(In.scan, [2, 1, 1, 28, 0, 33]);
  expect(await heard).toMatchObject({ text: 'hi!', codeName: 'QR Code' });
  expect(sent.map(([id, data]) => [id, ...data])).toEqual([[1, In.scan, 1, 0], [1, In.scan, 1, 0]]);
});

test('a refused command says why and the next one still works', async () => {
  const { link } = fakeLink((id, data, reply) => { if (id !== Out.ack) reply(In.status, [id, id === Out.mode ? 3 : 1, 0]); });
  const scanner = new SnapiScanner(link);
  await expect(scanner.mode('image')).rejects.toThrow('does not support');
  await scanner.aim(true);
});

test('silence ends in an error', async () => {
  const scanner = new SnapiScanner(fakeLink(() => {}).link, 20);
  await expect(scanner.begin()).rejects.toThrow('did not answer');
  expect(scanner.can.manage).toBe(false);
});
