import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { expect, it } from 'vitest';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { pairingLabel } from '../src/daemon/pairing-label.js';
import { flatLabel } from './label-camera.js';
import { startZebra } from './zebra-printer.js';

const pairing = {
  url: 'https://binventory.example.com/printer#pair=ABCDEF234567',
  code: 'ABCDEF234567',
  fingerprint: 'Xj7P-f_b7x2AR',
  expiresAt: Date.UTC(2026, 11, 27, 17, 48),
};
const offline = { error: 'Could not reach the inventory server', address: '192.0.2.17' };

it.for([203, 300] as const)('prints one pairing QR or an error without a QR at %i dpi', async (dpi, { onTestFinished }) => {
  const printer = await startZebra({ port: 0, dpi });
  onTestFinished(printer.stop);
  const socket = connect(printer.port, '127.0.0.1');
  onTestFinished(() => { socket.destroy(); });
  socket.write(pairingLabel(pairing, 'zebra', dpi));
  socket.write(pairingLabel(offline, 'zebra', dpi));
  await expect.poll(() => printer.labels.length).toBe(2);
  expect(printer.errors).toEqual([]);
  expect(printer.labels[0]).toMatchObject({ text: pairing.url, ecLevel: 'H' });
  expect(printer.labels[1]?.text).toBeNull();
  expect(printer.labels[1]?.data.includes(0)).toBe(true);
});

it('preserves the pairing fragment and its case on tape and leaves the offline label unscannable', async () => {
  const path = createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm');
  await prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(readFileSync(path)).buffer }, fireImmediately: true });
  for (const input of [pairing, offline]) {
    const tape = flatLabel(Buffer.from(pairingLabel(input, 'signmaker', 203)));
    expect(tape.width).toBe(240);
    expect(tape.data.includes(0)).toBe(true);
    const codes = await readBarcodes(tape as Parameters<typeof readBarcodes>[0], { formats: ['QRCode'] });
    expect(codes.map(({ text }) => text)).toEqual('url' in input ? [input.url] : []);
  }
});

it('prints both halves of the code, a case-sensitive fingerprint prefix and the expiration minute independently of the URL', () => {
  const label = (changes: Partial<typeof pairing>) => Buffer.from(pairingLabel({ ...pairing, ...changes }, 'zebra', 203));
  const original = label({});
  for (const change of [
    { code: 'BCDEF2234567' },
    { code: 'ABCDEF345678' },
    { fingerprint: 'XJ7P-f_b7x2AR' },
    { expiresAt: pairing.expiresAt + 60_000 },
  ]) expect(label(change).equals(original)).toBe(false);
  expect(label({ fingerprint: 'Xj7P-f_bABCDE', expiresAt: pairing.expiresAt + 1_000 }).equals(original)).toBe(true);
  const error = Buffer.from(pairingLabel(offline, 'signmaker', 203));
  expect(error.equals(pairingLabel({ ...offline, address: '192.0.2.18' }, 'signmaker', 203))).toBe(false);
  expect(error.equals(pairingLabel({ ...offline, error: 'No route' }, 'signmaker', 203))).toBe(false);
});
