import { expect, test } from 'vitest';
import { unhex } from '../src/protocol/bytes.js';
import { getRequest, packetSizeRequest, readEntries, response } from '../src/protocol/rsm.js';
import { In, Out, scanPart, SnapiScanner, splitManagement } from '../src/protocol/snapi.js';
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

test('long scans are read in both byte orders', () => {
  expect(scanPart(In.longScan, unhex('00 02 00 01 01 1c 00 41'))).toMatchObject({ count: 2, index: 1, codeType: 28 });
  expect(scanPart(In.longScan, unhex('02 00 01 00 01 1c 00 41'))).toMatchObject({ count: 2, index: 1, codeType: 28 });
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
