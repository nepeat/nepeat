import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { connect as tcp } from 'node:net';
import * as os from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { connect, type DaemonApi } from '../src/daemon/api.js';
import { openPrinter, type PrinterLink } from '../src/daemon/link.js';
import { commands, readZebraStatus } from '../src/daemon/protocol.js';
import { printPairing, showPairing, worker } from '../src/daemon/worker.js';
import type { PrinterTarget } from '../src/shared/printers.js';
import type { PrintOverview } from '../src/shared/printing.js';
import { zebraBytes } from '../src/shared/zpl.js';
import { startApp } from './helpers.js';
import { labelFor, startPod } from './printing.js';
import { simulatePrinter } from './usb-printer.js';
import { startZebra } from './zebra-printer.js';

vi.mock('node:os', async (original) => {
  const real = await original<typeof os>();
  return { ...real, networkInterfaces: vi.fn(real.networkInterfaces) };
});

async function setup() {
  const app = await startApp();
  const pod = await startPod(app);
  const login = await app.send('POST', '/api/print/daemons', { name: 'Station' });
  const keyFile = join(app.directory, 'api-key');
  const { key, id } = await login.json() as { key: string; id: number };
  writeFileSync(keyFile, key, { mode: 0o600 });
  const api = await connect(pod.address, keyFile);
  const printer = async (kind: PrinterTarget['kind'], dpi: 203 | 300 = 203) => {
    const zebra = kind === 'zebra';
    const saved = await app.send('POST', '/api/print/printers', {
      name: kind, kind, dpi, connection: zebra ? 'network' : 'usb', address: zebra ? '192.0.2.44' : null,
      serialNumber: null, daemonId: id,
    });
    expect(saved.status).toBe(200);
    return saved.json() as Promise<PrinterTarget>;
  };
  const item = await app.add({ type: 'bin', name: 'Needles' });
  const queue = async ({ id, dpi, kind }: PrinterTarget, length: 75 | 30 = 75) => {
    const label = { ...labelFor(item.id, length), printerId: id };
    const input = kind === 'zebra' ? { ...label, length: 25, picture: Buffer.alloc(zebraBytes(dpi), 255).toString('base64') } : label;
    expect((await app.send('POST', '/api/print/jobs', input)).status).toBe(201);
  };
  return {
    api, printer, queue, app, overview: () => app.get<PrintOverview>('/api/print'),
    async close() { await pod.stop(); await app.close(); },
  };
}

async function localZebra(port: number): Promise<PrinterLink> {
  const socket = tcp(port, '127.0.0.1');
  await once(socket, 'connect');
  return {
    async write(data) { socket.write(data); },
    async read(timeout) {
      const available = socket.read();
      if (available) return available;
      await once(socket, 'readable', { signal: AbortSignal.timeout(timeout) });
      return socket.read() ?? new Uint8Array();
    },
    async close() { socket.destroy(); },
  };
}

interface FakeUSB {
  open(): Promise<void>;
  close(): Promise<void>;
  transferOut(endpoint: number, data: Uint8Array): Promise<unknown>;
  transferIn(): Promise<{ data: DataView }>;
}

async function signMaker(printed: string[], fault = 0): Promise<PrinterLink> {
  const device: FakeUSB = await runInNewContext(`(${simulatePrinter.toString()})({ fault, printsFor: 120 }); navigator.usb.requestDevice()`, {
    navigator: {}, localStorage: { setItem() {} }, EventTarget, setTimeout, btoa, labelPrinted: (s: string) => printed.push(s), fault,
  });
  await device.open();
  return {
    async write(data) { await device.transferOut(1, data); },
    async read() { return new Uint8Array((await device.transferIn()).data.buffer); },
    close: () => device.close(),
  };
}

it('prints one TSPL2 label on the simulated SignMaker and only one boot notice on the first ready USB device', async ({ onTestFinished }) => {
  const station = await setup();
  onTestFinished(station.close);
  const printer = await station.printer('signmaker');
  const printed: string[] = [];
  await station.queue(printer);
  const unavailable = worker(station.api, () => signMaker(printed, 4));
  expect(await unavailable()).toBe(false);
  expect((await station.overview()).printers[1]?.problem).toContain('no label tape');
  const poll = worker(station.api, () => signMaker(printed));
  expect(await poll()).toBe(true);
  expect((await station.overview()).jobs[0]?.state).toBe('printed');
  let tried = 0;
  await printPairing('https://inventory.example.com', { error: 'No connection' },
    [printer, printer, printer], () => signMaker(printed, ++tried === 1 ? 1 : 0));
  expect(tried).toBe(2);
  expect(printed.map((s) => Buffer.from(s, 'base64').toString('latin1').endsWith('\r\nPRINT 1,1\r\n'))).toEqual([true, true]);
  expect(() => commands(printer, 31, Buffer.alloc(12400).toString('base64'))).toThrow();
  expect(() => commands(printer, 30, Buffer.alloc(11999).toString('base64'))).toThrow();
});

it('advertises 30 mm support and prints 240 rows on a simulated SignMaker', async ({ onTestFinished }) => {
  const station = await setup();
  onTestFinished(station.close);
  const printer = await station.printer('signmaker');
  await station.queue(printer, 30);
  const printed: string[] = [];
  expect(await worker(station.api, () => signMaker(printed))()).toBe(true);
  expect(printed).toHaveLength(1);
  expect(Buffer.from(printed[0]!, 'base64').toString('latin1')).toMatch(
    /^SIZE 54\.8 mm,30 mm\r\n.*BITMAP 29,5,50,235,0,.{11750}\r\nPRINT 1,1\r\n$/s,
  );
  expect((await station.overview()).jobs[0]?.state).toBe('printed');
});

it('prints the pairing code and the notice where the service may not read its own addresses', async ({ onTestFinished }) => {
  onTestFinished(() => void vi.mocked(os.networkInterfaces).mockReset());
  vi.mocked(os.networkInterfaces).mockImplementation(() => { throw new Error('Address family not supported'); });
  const target = { kind: 'signmaker', connection: 'usb', dpi: 203 } as PrinterTarget;
  const printed: string[] = [];
  const open = () => signMaker(printed);
  const code = { code: 'ABCDEFGHJKMN', fingerprint: 'x'.repeat(43), expiresAt: 1_800_000_000_000 };
  await printPairing('https://inventory.example.com', code, [target], open);
  await printPairing('https://inventory.example.com', { error: 'No connection' }, [target], open);
  expect(printed).toHaveLength(2);
});

it('waits for a printer that is ready later than the station, and prints the code once', async () => {
  const target = { kind: 'signmaker', connection: 'usb', dpi: 203 } as PrinterTarget;
  const notice = { code: 'ABCDEFGHJKMN', fingerprint: 'x'.repeat(43), expiresAt: 1_800_000_000_000 };
  const printed: string[] = [];
  let tries = 0;
  const open = async () => {
    if (++tries < 3) throw new Error('No matching two-way USB printer found');
    return signMaker(printed);
  };
  const show = (isPaired: boolean) => showPairing('https://inventory.example.com', notice, [target], open, () => isPaired, async () => {});
  expect(await show(false)).toBe(true);
  expect([tries, printed.length]).toEqual([3, 1]);
  expect(await show(true)).toBe(true);
  expect([tries, printed.length]).toEqual([3, 1]);
  tries = -100;
  expect(await show(false)).toBe(false);
  expect([tries, printed.length]).toEqual([-40, 1]);
});

it.for([203, 300] as const)('checks the Zebra at %i dpi, reports battery, and retries a result but never the print', async (dpi, { onTestFinished }) => {
  const station = await setup();
  onTestFinished(station.close);
  const printer = await station.printer('zebra', dpi);
  const zebra = await startZebra({ port: 0, dpi });
  onTestFinished(zebra.stop);
  let reports = 0;
  const loseAnswer: DaemonApi = async <T>(path: string, body: unknown) => {
    const answer = await station.api<T>(path, body);
    if (path === 'result' && ++reports === 1) throw new Error('Lost the response');
    return answer;
  };
  const poll = worker(loseAnswer, () => localZebra(zebra.port));
  await station.queue(printer);
  zebra.paused = true;
  expect(await poll()).toBe(false);
  expect((await station.overview()).printers[1]).toMatchObject({ problem: 'The printer is paused', battery: 87 });
  zebra.paused = false;
  await expect(poll()).rejects.toThrow('Lost the response');
  expect(await poll()).toBe(false);
  expect(reports).toBe(2);
  const status = await station.overview();
  expect(status.printers[1]).toMatchObject({ serialNumber: zebra.serialNumber, problem: null });
  expect(status.jobs[0]?.state).toBe('printed');
  await station.queue(printer);
  zebra.serialNumber = 'TESTDIFFERENT';
  expect(await worker(station.api, () => localZebra(zebra.port))()).toBe(false);
  expect((await station.overview()).jobs[0]?.state).toBe('waiting');
  expect(zebra.labels).toHaveLength(1);
  expect(zebra.errors).toEqual([]);
});

it('tells the app when no network printer addresses are configured', async ({ onTestFinished }) => {
  const station = await setup();
  onTestFinished(station.close);
  vi.stubEnv('BINV_PRINTER_NETWORKS', '');
  onTestFinished(() => void vi.unstubAllEnvs());
  await station.printer('zebra');
  await worker(station.api, openPrinter)();
  expect((await station.overview()).printers[1]?.problem).toBe('No printer addresses are listed on this station. Set printerNetworks to use a network printer.');
});

it('tells the app when a printer is not on the address list, without trying to reach it', async ({ onTestFinished }) => {
  const station = await setup();
  onTestFinished(station.close);
  vi.stubEnv('BINV_PRINTER_NETWORKS', '192.168.50.12/32');
  onTestFinished(() => void vi.unstubAllEnvs());
  await station.printer('zebra');
  await worker(station.api, openPrinter)();
  expect((await station.overview()).printers[1]?.problem).toBe('192.0.2.44 is not on the station’s address list. Check its printerNetworks setting.');
});

it('prints beside a Zebra that is switched off, and on that one once it is back', async ({ onTestFinished }) => {
  const station = await setup();
  onTestFinished(station.close);
  const [cart, sign] = [await station.printer('zebra'), await station.printer('signmaker')];
  const zebra = await startZebra({ port: 0 });
  onTestFinished(zebra.stop);
  const printed: string[] = [];
  let tries = 0;
  let giveUp = () => {};
  let isOn = false;
  const poll = worker(station.api, (target) => {
    if (target.id === sign.id) return signMaker(printed);
    if (isOn) return localZebra(zebra.port);
    return new Promise((_, reject) => {
      giveUp = () => reject(new Error('No route'));
      if (++tries === 1) giveUp();
    });
  });
  await station.queue(cart);
  await poll();
  expect((await station.overview()).printers[1]?.problem).toContain('Cannot reach this Zebra');
  await station.queue(sign);
  await station.queue(sign);
  expect([await poll(), await poll()]).toEqual([true, true]);
  expect(printed).toHaveLength(2);
  expect(tries).toBe(2);
  isOn = true;
  giveUp();
  await expect.poll(async () => {
    await poll();
    return (await station.overview()).jobs.map(({ state }) => state);
  }).toEqual(['printed', 'printed', 'printed']);
  expect(zebra.labels).toHaveLength(1);
});

it('does not reissue a claim if its response disappeared before printing, even on restart', async ({ onTestFinished }) => {
  const station = await setup();
  onTestFinished(station.close);
  const printer = await station.printer('signmaker');
  await station.queue(printer);
  const lost: DaemonApi = async <T>(path: string, body: unknown) => {
    const answer = await station.api<T>(path, body);
    if (path === 'status') throw new Error('Disconnected');
    return answer;
  };
  const labels: string[] = [];
  const open = () => signMaker(labels);
  await expect(worker(lost, open)()).rejects.toThrow('Disconnected');
  await station.app.db.run("UPDATE print_jobs SET changed_at = 0 WHERE state = 'printing'");
  await worker(station.api, open)();
  expect((await station.overview()).jobs[0]?.state).toBe('unclear');
  expect(labels).toHaveLength(0);
});

it('reads three Zebra status lines without returning raw device data', () => {
  const status = (out: number, open: number) =>
    readZebraStatus(`\x02030,${out},0,0203,000,0,0,0,000,0,0,0\x03\r\n\x02000,0,${open},0,0,2,0,0,00000000,1,000\x03\r\n\x020000,0\x03`);
  expect(status(1, 0)).toMatch(/out of labels/);
  expect(status(0, 1)).toMatch(/head is open/);
  expect(readZebraStatus('not status')).toMatch(/did not report/);
});
