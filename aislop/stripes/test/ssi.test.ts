import { expect, test } from 'vitest';
import { unhex } from '../src/protocol/bytes.js';
import { packetSizeRequest } from '../src/protocol/rsm.js';
import type { SerialLink } from '../src/protocol/serial.js';
import { Op, packet, SsiParser, SsiScanner, textLines, type Item, type Packet } from '../src/protocol/ssi.js';
import type { Picture, Scan } from '../src/protocol/types.js';

const scannerPacket = (opcode: number, data: ArrayLike<number> = [], status = 0) => packet(opcode, data, status, 0);
const ACK = scannerPacket(Op.ack);

/** A serial port with a scripted scanner behind it. `byByte` hands every answer over one byte at a time. */
function fakePort(script: (packet: Packet, reply: (...chunks: Uint8Array[]) => void) => void, byByte = false) {
  const sent: Packet[] = [];
  const woken: number[] = [];
  let listener: (bytes: Uint8Array) => void = () => {};
  const reply = (...chunks: Uint8Array[]) => queueMicrotask(() => {
    for (const chunk of chunks) {
      if (byByte) for (const byte of chunk) listener(Uint8Array.of(byte));
      else listener(chunk);
    }
  });
  const link: SerialLink = {
    name: 'fake', simulated: true,
    async write(bytes) {
      if (bytes.length === 1) return void woken.push(bytes[0]!);
      const heard: Packet = { opcode: bytes[1]!, status: bytes[3]!, data: bytes.slice(4, bytes[0]) };
      sent.push(heard);
      script(heard, reply);
    },
    onData(heard) { listener = heard; return () => {}; },
    onClose: () => () => {},
    close: async () => {},
  };
  return { link, sent, woken, reply };
}

/** A scanner that knows management: packet size 240, and takes every value. */
const managed = (heard: Packet, reply: (...chunks: Uint8Array[]) => void) => {
  if (heard.opcode !== Op.manage) return;
  const command = heard.data[2]!;
  if (command === 0x20) reply(unhex('0C 80 00 00 00 08 20 00 00 F0 00 F0 FD 6C'));
  else reply(scannerPacket(Op.manage, [0, 4, command, 0]));
};

const scanned = (scanner: SsiScanner, count: number) => new Promise<Scan[]>(resolve => {
  const scans: Scan[] = [];
  scanner.on('scan', scan => { if (scans.push(scan) === count) resolve(scans); });
});

const packets = (items: Item[]) => items.flatMap(item => 'packet' in item ? [item.packet] : []);

test('packets are framed like the examples of the guides', () => {
  expect([...packet(Op.manage, packetSizeRequest(0xffff))]).toEqual([...unhex('0A 80 04 00 00 06 20 00 FF FF FD 4E')]);
  expect([...packet(Op.manage, unhex('00 08 02 00 27 4D 42 00'))]).toEqual([...unhex('0C 80 04 00 00 08 02 00 27 4D 42 00 FE B0')]);
});

test('the parser finds packets behind noise, in halves and several at once', () => {
  const parser = new SsiParser();
  const answer = unhex('0C 80 00 00 00 08 20 00 00 F0 00 F0 FD 6C');
  expect(packets(parser.push(Uint8Array.from([0xff, 0, 0x41, ...answer.slice(0, 5)])))).toEqual([]);
  const found = packets(parser.push(Uint8Array.from([...answer.slice(5), ...ACK, ...ACK])));
  expect(found.map(({ opcode }) => opcode)).toEqual([Op.manage, Op.ack, Op.ack]);
});

test('noise that promises a long packet does not hide the one behind it', () => {
  const parser = new SsiParser();
  expect(parser.push(Uint8Array.from([0xfe, 0xf3, 0, 0, ...ACK]))).toEqual([]);
  expect(packets(parser.flush())).toHaveLength(1);
});

test('text is told apart from broken packets', () => {
  const read = (bytes: Uint8Array) => textLines(bytes).map(line => new TextDecoder().decode(line));
  expect(read(new TextEncoder().encode('4006381333931\r\nABC\r'))).toEqual(['4006381333931', 'ABC']);
  expect(read(unhex('07 F3 00 00 1C 68 69'))).toEqual([]);
});

test('a session starts over a line that delivers byte by byte', async () => {
  const port = fakePort(managed, true);
  const scanner = new SsiScanner(port.link);
  await scanner.begin();
  expect(scanner.can.manage).toBe(true);
  expect(port.woken).toEqual([0]);
  expect([...port.sent[1]!.data]).toEqual([0, 9, 5, 0, 0, 238, 0x46, 0, 1]);
});

test('decode data is acknowledged, a repeat is dropped, and parts are joined', async () => {
  const port = fakePort(() => {}, true);
  const scanner = new SsiScanner(port.link);
  const heard = scanned(scanner, 3);
  const first = [0x1c, 104, 105];
  port.reply(scannerPacket(Op.decode, first), scannerPacket(Op.decode, first, 1));
  port.reply(scannerPacket(Op.decode, [0x2d, 65, 66], 2), scannerPacket(Op.decode, [0x2d, 67]));
  port.reply(scannerPacket(Op.decode, [0x99, 0x1a, 2, 0, 0, 3, 65, 66, 67, 0, 0, 4, 68, 69, 70, 71]));
  expect((await heard).map(({ text, codeName, codeType }) => [text, codeName, codeType])).toEqual([
    ['hi', 'QR Code', 28], ['ABC', 'Aztec', 45], ['ABCDEFG', 'MicroPDF417', 26],
  ]);
  expect(port.sent.map(({ opcode }) => opcode)).toEqual([Op.ack, Op.ack, Op.ack, Op.ack, Op.ack]);
});

test('a wrong checksum is answered with a resend request', async () => {
  const good = scannerPacket(Op.decode, [3, 111, 107]);
  const bad = good.slice();
  bad[bad.length - 1]! ^= 1;
  const port = fakePort((heard, reply) => { if (heard.opcode === Op.nak) reply(scannerPacket(Op.decode, [3, 111, 107], 1)); });
  const scanner = new SsiScanner(port.link, 100, 10);
  const heard = scanned(scanner, 1);
  port.reply(bad);
  expect((await heard)[0]).toMatchObject({ text: 'ok', codeName: 'Code 128' });
  expect(port.sent.map(({ opcode }) => opcode)).toEqual([Op.nak, Op.ack]);
});

test('a command is sent again after silence and after a resend request', async () => {
  const answers = [undefined, scannerPacket(Op.nak, [1]), ACK];
  const port = fakePort((_, reply) => {
    const answer = answers.shift();
    if (answer) reply(answer);
  });
  await new SsiScanner(port.link, 30).aim(true);
  expect(port.sent.map(({ opcode, status }) => [opcode, status])).toEqual([[Op.aimOn, 0], [Op.aimOn, 1], [Op.aimOn, 1]]);
  expect(port.woken.length).toBeGreaterThanOrEqual(2);
});

test('a refusal says why', async () => {
  const port = fakePort((_, reply) => reply(scannerPacket(Op.nak, [6])));
  await expect(new SsiScanner(port.link).trigger(true)).rejects.toThrow('present mode');
});

test('without management, the beeper and the green light use their opcodes', async () => {
  const port = fakePort((heard, reply) => reply(heard.opcode === Op.manage ? scannerPacket(Op.nak, [2]) : ACK));
  const scanner = new SsiScanner(port.link);
  await scanner.begin();
  expect(scanner.can.manage).toBe(false);
  await scanner.action(6000, 4);
  await scanner.action(6000, 43);
  await expect(scanner.action(6000, 47)).rejects.toThrow('does not support');
  expect(port.sent.slice(1).map(({ opcode, data }) => [opcode, ...data])).toEqual([[Op.beep, 4], [Op.ledOn, 1]]);
});

test('a long answer in two packets is joined', async () => {
  const whole = unhex('00 1D 02 00 27 4D 41 01 42 00 0E 00 00 00 00 01 03 02 03 03 03 04 03 05 03 06 03 FF FF');
  const port = fakePort((heard, reply) => {
    if (heard.opcode === Op.manage) reply(scannerPacket(Op.manage, whole.slice(0, 10), 2), scannerPacket(Op.manage, whole.slice(10)));
  });
  const found = await new SsiScanner(port.link).getAttributes([10061]);
  expect(found.get(10061)?.value).toHaveLength(14);
});

test('a port that only sends text gives scans and nothing else', async () => {
  const port = fakePort(() => {}, true);
  const scanner = new SsiScanner(port.link, 10, 10);
  await expect(scanner.begin()).rejects.toThrow('did not answer');
  expect(port.sent).toHaveLength(3);
  const heard = scanned(scanner, 2);
  port.reply(new TextEncoder().encode('12345\r\nno suffix'));
  expect((await heard).map(({ text }) => text)).toEqual(['12345', 'no suffix']);
  expect(scanner.can).toMatchObject({ manage: false, control: false });
});

test.each([false, true])('f7 sets the mode, and a picture in packets b1 is joined; byte by byte: %s', async byByte => {
  const picture = [0xff, 0xd8, 1, 2, 3, 4, 5];
  const whole = [0, 0, 0, picture.length, 1, 0, 1, 0, 0x31, 8, ...picture];
  const { link, sent, reply } = fakePort((heard, send) => { if (heard.opcode === Op.imageMode) send(ACK); }, byByte);
  const scanner = new SsiScanner(link);
  const pictures: Picture[] = [];
  const received: number[] = [];
  scanner.on('picture', one => pictures.push(one));
  scanner.on('receiving', ({ got }) => received.push(got));
  for (const mode of ['video', 'barcode', 'image'] as const) await scanner.mode(mode);
  expect(sent.map(({ opcode, data }) => [opcode, ...data])).toEqual([[0xf7, 2], [0xf7, 0], [0xf7, 1]]);
  sent.length = 0;
  for (let round = 0; round < 2; round++) {
    reply(scannerPacket(Op.imageData, whole.slice(0, 7), 2), scannerPacket(Op.imageData, whole.slice(7, 12), 2));
    reply(scannerPacket(Op.imageData, whole.slice(7, 12), 3), scannerPacket(Op.imageData, whole.slice(12)));
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  expect(pictures).toHaveLength(2);
  expect(pictures[1]).toMatchObject({ mode: 'image', format: 'jpeg', header: Uint8Array.from(whole.slice(0, 10)), data: Uint8Array.from(picture) });
  expect(received).toEqual([2, 2]);
  expect(sent.map(({ opcode }) => opcode)).toEqual(new Array(8).fill(Op.ack));
  await scanner.close();
});

test('a picture over SSI may state its size in either byte order, and a cut one is a fault', async () => {
  const { link, reply } = fakePort(() => {});
  const scanner = new SsiScanner(link);
  const heard: unknown[] = [];
  scanner.on('picture', ({ data }) => heard.push(data.length));
  scanner.on('fault', error => heard.push(error.message));
  reply(scannerPacket(Op.imageData, [2, 0, 0, 0, 1, 0, 1, 0, 0x31, 8, 0xff, 0xd8]));
  reply(scannerPacket(Op.imageData, [0, 0, 0, 9, 1, 0, 1, 0, 0x31, 8, 0xff, 0xd8]));
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(heard).toEqual([2, 'A picture came with 2 bytes, which is not the size it states']);
  await scanner.close();
});

test('a scanner that does not know f7 refuses pictures and stays with barcodes', async () => {
  const { link } = fakePort((heard, send) => { if (heard.opcode === Op.imageMode) send(scannerPacket(Op.nak, [2])); });
  const scanner = new SsiScanner(link);
  await expect(scanner.mode('image')).rejects.toThrow('does not support');
  await scanner.mode('barcode');
  await scanner.close();
});
