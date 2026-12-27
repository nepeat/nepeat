import { once } from 'node:events';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import { expect, it } from 'vitest';
import { zebraBytes, zebraCommands } from '../src/shared/zpl.js';
import { startZebra } from './zebra-printer.js';

const COUNT = '! U1 getvar "odometer.total_label_count"\r\n';

it.for([203, 300] as const)('reads status, one %i dpi label and the new count over one TCP connection', async (dpi, { onTestFinished }) => {
  const printer = await startZebra({ port: 0, dpi });
  const socket = connect(printer.port, '127.0.0.1');
  onTestFinished(async () => {
    socket.destroy();
    await printer.stop();
  });
  const answers = createInterface({ input: socket, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const line = async () => (await answers.next()).value;
  const status = async () => [await line(), await line(), await line()];
  socket.write('! U1 getvar "device.uni');
  socket.write('que_id"\r\n! U1 getvar "power.percent_full"\r\n! U1 getvar "head.resolution.in_dpi"\r\n');
  socket.write(`${COUNT}~HS`);
  expect(await line()).toBe('"TESTZEBRA001"');
  expect(await line()).toBe('"87"');
  expect(await line()).toBe(`"${dpi}"`);
  expect(await line()).toBe('"0"');
  const ready = await status();
  expect(ready).toEqual([
    `\x02030,0,0,0${dpi},000,0,0,0,000,0,0,0\x03`,
    '\x02000,0,0,0,0,2,0,0,00000000,1,000\x03',
    '\x020000,0\x03',
  ]);

  const width = dpi === 203 ? 384 : 600;
  const bytes = width * dpi / 8;
  expect(zebraBytes(dpi)).toBe(bytes);
  const picture = new Uint8Array(bytes).fill(0xff);
  picture.set([0x7f, 0xfe, 0x5e, 0x7e]);
  picture[width / 8] = 0;
  const commands = zebraCommands(dpi, picture);
  expect(new TextDecoder().decode(commands)).toContain(`^GFA,${bytes},${bytes},${width / 8},8001A181`);
  socket.write(commands.subarray(0, 151));
  socket.write(commands.subarray(151));
  socket.write(`~HS\r\n${COUNT}`);
  expect(await status()).toEqual(ready);
  expect(await line()).toBe('"1"');
  expect(printer.errors).toEqual([]);
  expect(printer.labels).toHaveLength(1);
  const { data } = printer.labels[0]!;
  expect([0, 1, 14, 15, width, width + 7, width + 8].map((dot) => data[dot * 4])).toEqual([0, 255, 255, 0, 0, 0, 255]);
});

it('refuses a different image size or an unsupported resolution', () => {
  expect(() => zebraCommands(300, new Uint8Array(zebraBytes(203)))).toThrow(/size/);
  expect(() => zebraCommands(203, new Uint8Array(zebraBytes(203) + 1))).toThrow(/size/);
  expect(() => zebraBytes(600 as 203)).toThrow(/dpi/);
});

it('rejects extra ZPL commands, incorrect row counts and incomplete labels without advancing the counter', async ({ onTestFinished }) => {
  const printer = await startZebra({ port: 0 });
  onTestFinished(printer.stop);
  const job = new TextDecoder().decode(zebraCommands(203, new Uint8Array(zebraBytes(203))));
  for (const bad of [job.replace('^PQ1', '^PQ2'), job.replace(',48,', ',47,'), job.slice(0, -1)]) {
    const socket = connect(printer.port, '127.0.0.1');
    socket.end(bad);
    await once(socket, 'close');
  }
  expect(printer.errors).toEqual([
    'Unexpected ZPL label format',
    'The graphic field does not match the label dimensions',
    'Incomplete printer command',
  ]);
  expect(printer.labels).toHaveLength(0);
});
