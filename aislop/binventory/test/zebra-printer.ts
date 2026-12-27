import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';

const STATUS = '~HS';
const FORMAT = /^\^XA\^PW(\d+)\^LL(\d+)\^LH0,0\^PON\^FWN\^LRN\^JZN\^FO0,0\^GFA,(\d+),(\d+),(\d+),([0-9A-F]+)\^FS\^PQ1\^XZ$/;

async function draw(format: string, dpi: 203 | 300) {
  const match = FORMAT.exec(format);
  if (!match) throw new Error('Unexpected ZPL label format');
  const [width, height, count, size, row] = match.slice(1, 6).map(Number);
  const hex = match[6]!;
  if (height !== dpi || width !== (dpi === 203 ? 384 : 600)) {
    throw new Error('Unexpected label dimensions');
  }
  if (row !== width / 8 || size !== row * height || count !== size || hex.length !== size * 2) {
    throw new Error('The graphic field does not match the label dimensions');
  }
  const bitmap = Buffer.from(hex, 'hex');
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let dot = 0; dot < width * height; dot++) {
    if (bitmap[dot >> 3]! & (0x80 >> (dot & 7))) data.fill(0, dot * 4, dot * 4 + 3);
  }
  const picture = { data, width, height };
  const [qr] = await readBarcodes(picture as Parameters<typeof readBarcodes>[0], { formats: ['QRCode'] });
  return { ...picture, dpi, text: qr?.text ?? null, ecLevel: qr?.ecLevel };
}

interface Options {
  port?: number;
  serialNumber?: string;
  battery?: number | null;
  dpi?: 203 | 300;
}

export async function startZebra({ port = 9100, serialNumber = 'TESTZEBRA001', battery = 87, dpi = 203 }: Options = {}) {
  const path = createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm');
  const wasmBinary = new Uint8Array(readFileSync(path)).buffer;
  await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
  const sockets = new Set<Socket>();
  const labels: Awaited<ReturnType<typeof draw>>[] = [];
  const errors: string[] = [];
  const state = { serialNumber, battery, dpi, paused: false, labels, errors };
  const status = () => [
    `\x02030,0,${Number(state.paused)},0${state.dpi},000,0,0,0,000,0,0,0\x03\r\n`,
    '\x02000,0,0,0,0,2,0,0,00000000,1,000\x03\r\n',
    '\x020000,0\x03\r\n',
  ].join('');
  const requests = [
    [STATUS, status],
    ['! U1 getvar "device.unique_id"\r\n', () => `"${state.serialNumber}"\r\n`],
    ['! U1 getvar "power.relative_state_of_charge"\r\n', () => `"${state.battery ?? '?'}"\r\n`],
    ['! U1 getvar "power.percent_full"\r\n', () => `"${state.battery ?? '?'}"\r\n`],
    ['! U1 getvar "head.resolution.in_dpi"\r\n', () => `"${state.dpi}"\r\n`],
    ['! U1 getvar "odometer.total_label_count"\r\n', () => `"${labels.length}"\r\n`],
  ] as const;

  const serve = async (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    let input = '';
    try {
      for await (const chunk of socket.setEncoding('latin1')) {
        input += chunk;
        while (input) {
          input = input.replace(/^[\r\n]+/, '');
          if (input.startsWith('^XA')) {
            const end = input.indexOf('^XZ');
            if (end < 0) {
              if (input.length > 46_000) throw new Error('Oversized ZPL label');
              break;
            }
            labels.push(await draw(input.slice(0, end + 3), state.dpi));
            input = input.slice(end + 3);
            continue;
          }
          const request = requests.find(([text]) => input.startsWith(text));
          if (!request) {
            if ('^XA'.startsWith(input) || requests.some(([text]) => text.startsWith(input))) break;
            throw new Error('Unexpected printer command');
          }
          socket.write(request[1]());
          input = input.slice(request[0].length);
        }
      }
      if (input) throw new Error('Incomplete printer command');
    } catch (error) {
      errors.push((error as Error).message);
      socket.destroy();
    }
  };
  const server = createServer((socket) => void serve(socket));
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return Object.assign(state, {
    port: (server.address() as AddressInfo).port,
    async stop() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  });
}
