import { describe, expect, test } from 'vitest';
import { hex, unhex } from '../src/protocol/bytes.js';
import { In, Out, splitManagement } from '../src/protocol/snapi.js';
import { Secrets, Trace } from '../src/protocol/trace.js';
import { getRequest } from '../src/protocol/rsm.js';
import type { Attribute, HidLink } from '../src/protocol/types.js';
import { isSnapi } from '../src/probe/device.js';
import { devices } from '../src/probe/checks.js';
import { exportJson, type Found } from '../src/probe/record.js';

const SERIAL = 'M1NV3NT3D00042';
const ADDRESS = [0x02, 0xaa, 0xbb, 0xcc, 0xdd, 0xee];
const bytes = (text: string) => [...new TextEncoder().encode(text)];
const be = (value: number) => [value >> 8, value & 0xff];

const textEntry = (id: number, value: number[], offset = 0, whole = value.length + offset) =>
  [...be(id), 0x53, 0, ...be(whole), ...be(offset), ...value];
function answer(entries: number[], command = 2): number[] {
  const body = [command, 0, ...entries, 0xff, 0xff];
  return [...be(body.length + 2), ...body];
}

/** Management reports as they come in, `size` bytes of the message each. */
function incoming(trace: Trace, message: number[], size = 28): void {
  for (let at = 0; at < message.length; at += size) {
    const part = message.slice(at, at + size);
    const data = new Uint8Array(30);
    data.set([at + size < message.length ? 0x10 : 0, part.length, ...part]);
    trace.add({ way: 'in', id: In.manage, data });
    trace.add({ way: 'out', id: Out.ack, data: Uint8Array.from([In.manage, 1, 0]) });
  }
}

/** Every byte that the management reports in the export carry, in one row. */
const carried = (trace: Trace, secrets: Secrets) => Buffer.from(trace.export(secrets)
  .filter(line => line.id === '0x27' && line.way === 'in')
  .flatMap(line => { const data = unhex(line.data!); return [...data.subarray(2, 2 + data[1]!)]; }));

const found = (change: Partial<Found> = {}): Found => ({
  browser: { agent: 'test', platform: 'test', supported: {} },
  hid: [], usb: [], serial: [], readings: {}, watched: {}, actions: [], scans: [], pictures: [], errors: [], ...change,
});

function leaks(text: string, secret: number[]): boolean {
  const plain = String.fromCharCode(...secret);
  const forms = [plain, hex(Uint8Array.from(secret)), hex(Uint8Array.from(secret), ' '), hex(Uint8Array.from(secret), ':')];
  return forms.some(form => text.toLowerCase().includes(form.toLowerCase()));
}

describe('masking', () => {
  test.each([28, 9, 5, 1])('a serial number split over reports of %i bytes', size => {
    const trace = new Trace();
    const secrets = new Secrets();
    secrets.add(SERIAL);
    incoming(trace, answer(textEntry(616, bytes(`name ${SERIAL} end`))), size);
    const out = carried(trace, secrets).toString('latin1');
    expect(out).not.toContain(SERIAL.slice(0, 4));
    expect(out).toContain('name ' + 'x'.repeat(SERIAL.length) + ' end');
  });

  test('a serial number over two and over three reports', () => {
    for (const lead of [10, 35]) {
      const trace = new Trace();
      const secrets = new Secrets();
      const serial = 'S'.concat('0123456789'.repeat(4));
      secrets.add(serial);
      incoming(trace, answer(textEntry(616, bytes('.'.repeat(lead) + serial))));
      expect(trace.lines.filter(line => line.id === In.manage).length).toBeGreaterThanOrEqual(lead > 20 ? 3 : 2);
      expect(carried(trace, secrets).toString('latin1')).not.toMatch(/0123|6789/);
    }
  });

  test('the value of 534 is hidden before anything is known about it, also when the answer is cut off or comes in pieces', () => {
    const whole = answer(textEntry(534, bytes(SERIAL)));
    for (const message of [whole, whole.slice(0, 18), answer(textEntry(534, bytes(SERIAL.slice(7)), 7), 4)]) {
      const trace = new Trace();
      incoming(trace, message, 6);
      trace.add({ way: 'out', id: Out.manage, data: splitManagement(getRequest([533]))[0]! });
      incoming(trace, answer(textEntry(533, bytes('DS2278-SR'))));
      const out = carried(trace, new Secrets()).toString('latin1');
      expect(out).not.toContain('M1NV');
      expect(out).not.toContain('D000');
      expect(out).toContain('DS2278-SR');
    }
  });

  test('in an answer with several attributes only the secret ones go', () => {
    const trace = new Trace();
    incoming(trace, answer([...textEntry(533, bytes('DS2278-SR')), ...textEntry(534, bytes(SERIAL)), ...be(541), 0x41, 0, 0x42, ...be(6), 0, 0, ...ADDRESS, ...textEntry(20004, bytes('FW1'))]));
    const out = carried(trace, new Secrets());
    expect(leaks(out.toString('latin1'), bytes(SERIAL))).toBe(false);
    expect(out.includes(Buffer.from(ADDRESS))).toBe(false);
    expect(out.toString('latin1')).toContain('FW1');
    expect(out.toString('latin1')).toContain('DS2278-SR');
  });

  test('a UTF-8 value, feature reports and UTF-16', () => {
    const trace = new Trace();
    const secrets = new Secrets();
    secrets.add('Sériål-0042');
    secrets.add(SERIAL);
    incoming(trace, answer(textEntry(616, bytes('Ünit Sériål-0042 ✓'))), 8);
    trace.add({ way: 'feature', id: 0x31, data: Uint8Array.from(bytes(SERIAL.slice(0, 6))) });
    trace.add({ way: 'feature', id: 0x32, data: Uint8Array.from(bytes(SERIAL.slice(6))) });
    trace.add({ way: 'feature', id: 0x33, data: new Uint8Array(Buffer.from(SERIAL, 'utf16le')) });
    const out = JSON.stringify(trace.export(secrets));
    expect(carried(trace, secrets).includes(Buffer.from('Sériål'))).toBe(false);
    for (const part of [SERIAL.slice(0, 6), SERIAL.slice(6)]) expect(out).not.toContain(hex(Uint8Array.from(bytes(part))));
    expect(out).not.toContain(hex(new Uint8Array(Buffer.from('M1', 'utf16le'))));
  });

  test('a Bluetooth address as text, as six bytes and turned around', () => {
    for (const value of ['02:AA:BB:CC:DD:EE', '02aabbccddee', ADDRESS]) {
      const secrets = new Secrets();
      secrets.learn({ id: typeof value === 'string' ? 616 : 541, type: typeof value === 'string' ? 'S' : 'A', value });
      const trace = new Trace();
      incoming(trace, answer(textEntry(616, [...ADDRESS, 1, ...[...ADDRESS].reverse(), ...bytes('02-aa-bb-cc-dd-ee 02AABBCCDDEE')])), 4);
      const out = carried(trace, secrets);
      expect(out.includes(Buffer.from(ADDRESS))).toBe(false);
      expect(out.includes(Buffer.from([...ADDRESS].reverse()))).toBe(false);
      expect(out.toString('latin1').toLowerCase()).not.toMatch(/aa.?bb/);
    }
  });

  test('scan content never leaves, the counters stay', () => {
    const trace = new Trace();
    trace.add({ way: 'in', id: In.scan, data: Uint8Array.from([1, 0, 5, 3, 0, ...bytes('hello')]) });
    trace.add({ way: 'in', id: In.longScan, data: Uint8Array.from([0, 2, 0, 1, 5, 3, 0, ...bytes('world')]) });
    const [short, long] = trace.export(new Secrets());
    expect(short!.data).toBe('0100050300' + '78'.repeat(5));
    expect(long!.data).toBe('00020001050300' + '78'.repeat(5));
  });

  test('the whole file', () => {
    const secrets = new Secrets();
    const serial: Attribute = { id: 534, type: 'S', value: SERIAL };
    const address: Attribute = { id: 541, type: 'A', element: 'B', value: ADDRESS };
    for (const attribute of [serial, address]) secrets.learn(attribute);
    secrets.add('USB0SERIAL99');
    const trace = new Trace();
    trace.note(`Fault: ${SERIAL} 02:aa:bb:cc:dd:ee`);
    incoming(trace, answer(textEntry(534, bytes(SERIAL))), 3);
    const file = exportJson(found({
      usb: [{ serialNumber: 'USB0SERIAL99', product: `Cradle ${SERIAL}` }],
      readings: { 'In the cradle': { at: 'now', ids: [533, 534], checks: [{ name: 'a', state: 'ok', attribute: serial }, { name: 'b', state: 'ok', attribute: address }], everything: [serial, address, { id: 700, type: 'A', value: [1, ...ADDRESS, 2] }] } },
      scans: [{ step: 'Scan a code', codeType: 3, codeName: 'Code 128', length: 4 }],
      errors: [`lost ${SERIAL.toLowerCase()}`],
    }), trace, secrets);
    for (const secret of [bytes(SERIAL), bytes('USB0SERIAL99'), ADDRESS]) expect(leaks(file, secret)).toBe(false);
    const parsed = JSON.parse(file) as Found;
    expect(parsed.readings['In the cradle']!.ids).toEqual([533, 534]);
    expect(parsed.readings['In the cradle']!.everything![2]!.value).toEqual([1, 120, 120, 120, 120, 120, 120, 2]);
    expect(parsed.scans[0]).toMatchObject({ data: 'xxxx' });
  });

  test('the live trace is left as it was', () => {
    const trace = new Trace();
    incoming(trace, answer(textEntry(534, bytes(SERIAL))));
    trace.export(new Secrets());
    expect(Buffer.from(trace.messages()[0]!).toString('latin1')).toContain(SERIAL);
  });

  test('feature reads are recorded', async () => {
    const trace = new Trace();
    const link = trace.wrap({ feature: async () => Uint8Array.of(1, 2), onReport: () => () => {} } as unknown as HidLink);
    await link.feature(0x31);
    expect(trace.lines).toMatchObject([{ way: 'feature', id: 0x31 }]);
  });
});

test('SNAPI is told by its reports, also in a child collection', () => {
  const one = (output: number[]) => ({ usagePage: 1, usage: 1, input: [], feature: [], children: [], output: output.map(id => ({ id, bytes: 1 })) });
  expect(isSnapi([{ ...one([1]), children: [one([0x0d])] }])).toBe(true);
  expect(isSnapi([one([1])])).toBe(false);
});

test('cradle and scanner are told apart by their model numbers', () => {
  const reading = { at: '', checks: [], everything: [{ id: 533, type: 'S' as const, value: 'CR2278-PC' }, { id: 900, type: 'S' as const, value: 'DS2278-SR' }] };
  expect(devices(reading).map(one => one.kind)).toEqual(['Cradle', 'Scanner']);
});
