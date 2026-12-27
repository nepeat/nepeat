import { constants } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAllowedAddress, openPrinter, pairingPrinters } from '../src/daemon/link.js';
import type { PrinterTarget } from '../src/shared/printers.js';

const fs = vi.hoisted(() => ({ readdir: vi.fn(), readFile: vi.fn(), open: vi.fn() }));
vi.mock('node:fs/promises', () => fs);
vi.mock('node:net', async (original) => ({
  ...(await original<typeof import('node:net')>()),
  Socket: class {
    constructor() {
      throw new Error('Unexpected network connection');
    }
  },
}));

const printer: PrinterTarget = {
  id: 5,
  name: 'Spare stickers',
  connection: 'usb',
  kind: 'zebra',
  daemonId: 1,
  port: null,
  address: null,
  serialNumber: null,
  dpi: 203,
  media: '2x1',
  online: false,
  battery: null,
  problem: null,
};
const labels = { kind: 'zebra', vid: 'face', pid: '0101' };
const bind = (selectors: object) => vi.stubEnv('BINV_USB_BINDINGS', JSON.stringify(selectors));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('network printer policy', () => {
  it.each([undefined, ''])('opens no network printer with the address list set to %s', async (networks) => {
    vi.stubEnv('BINV_PRINTER_NETWORKS', networks);
    for (const address of ['10.255.0.5', '172.16.1.2', '192.168.11.4', '127.0.0.1']) {
      expect(isAllowedAddress(address)).toBe(false);
      await expect(openPrinter({ ...printer, kind: 'zebra', connection: 'network', address, port: 9100 }))
        .rejects.toThrow('No printer addresses');
    }
  });

  it('defaults to literal private IPv4 addresses, not names, alternate encodings or loopback', () => {
    vi.stubEnv('BINV_PRINTER_NETWORKS', '10.0.0.0/8,172.16.0.0/12,192.168.0.0/16');
    for (const address of ['10.255.0.5', '172.16.1.2', '172.31.254.255', '192.168.11.4']) {
      expect(isAllowedAddress(address), address).toBe(true);
    }
    for (const address of [
      'printer.lan',
      'printer.local',
      'localhost',
      '0.0.0.0',
      '127.0.0.1',
      '172.15.1.2',
      '172.32.1.2',
      '169.254.169.254',
      '192.169.0.2',
      '10.0.0.256',
      '10.1',
      '10.0.0.02',
      '10.0.0.1\n',
      ' 10.0.0.1',
      '0xa000001',
      '167772161',
      '10.0.0.1:9100',
      '::ffff:10.0.0.1',
      '::1',
      '10.0.0.1\0.example.org',
    ])
      expect(isAllowedAddress(address), address).toBe(false);
  });

  it('replaces defaults, requires explicit loopback and fails closed on invalid subnets', () => {
    vi.stubEnv('BINV_PRINTER_NETWORKS', '192.168.20.0/25,127.0.0.1/32');
    expect(isAllowedAddress('192.168.20.1')).toBe(true);
    expect(isAllowedAddress('192.168.20.128')).toBe(false);
    expect(isAllowedAddress('10.0.0.1')).toBe(false);
    expect(isAllowedAddress('127.0.0.1')).toBe(true);
    expect(isAllowedAddress('127.0.0.2')).toBe(false);
    for (const networks of [
      '',
      '0.0.0.0/0',
      '10.0.0.0/7',
      '10.0.0.0/8,127.0.0.1',
      '10.0.0.1/8',
      '10.0.0.0/8,8.0.0.0/8',
    ]) {
      vi.stubEnv('BINV_PRINTER_NETWORKS', networks);
      expect(isAllowedAddress('10.0.0.1'), networks).toBe(false);
    }
  });

  it('checks both the address and the raw printer port before opening a socket', async () => {
    vi.stubEnv('BINV_PRINTER_NETWORKS', '127.0.0.1/32');
    const target = { ...printer, connection: 'network', address: '127.0.0.1', port: 9100 } as const;
    for (const port of [null, 0, 80, 9101]) {
      await expect(openPrinter({ ...target, port })).rejects.toThrow('Not an allowed');
    }
    await expect(openPrinter({ ...target, address: 'localhost' })).rejects.toThrow('Not an allowed');
    await expect(openPrinter({ ...target, kind: 'signmaker' })).rejects.toThrow('Not an allowed');
    await expect(openPrinter({ ...target, connection: 'browser' })).rejects.toThrow('Not an allowed');
  });
});

function fixture(...serials: string[]) {
  const file = { read: vi.fn(), write: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
  const files = new Map<string, string>();
  for (const [index, serial] of serials.entries()) {
    const base = `/sys/class/usbmisc/lp${index}/device/`;
    files.set(base + 'bInterfaceClass', '07\n');
    files.set(base + 'bInterfaceProtocol', '02\n');
    files.set(base + '../idVendor', `${labels.vid}\n`);
    files.set(base + '../idProduct', `${labels.pid}\n`);
    files.set(base + '../serial', `${serial}\n`);
  }
  fs.readdir.mockResolvedValue(['other', ...serials.map((_, i) => `lp${i}`)]);
  fs.readFile.mockImplementation(async (path: string) => files.get(path));
  fs.open.mockResolvedValue(file);
  return { file, files };
}

describe('local USB bindings', () => {
  it('supplies pairing candidates without opening anything or knowing app printer IDs', async () => {
    bind({ tape: { kind: 'signmaker', vid: 'face', pid: '0102' }, labels: { ...labels, dpi: 300, serial: 'TEST-B' } });
    const printers = pairingPrinters();
    expect(printers).toMatchObject([
      { name: 'tape', kind: 'signmaker', dpi: 203, media: 'tape', connection: 'usb' },
      { name: 'labels', kind: 'zebra', dpi: 300, media: '2x1', serialNumber: null },
    ]);
    expect(fs.readdir).not.toHaveBeenCalled();
    fixture('TEST-A', 'TEST-B');
    await (await openPrinter(printers[1]!)).close();
    await (await openPrinter({ ...printer, dpi: 300 })).close();
    expect(fs.open).toHaveBeenCalledTimes(2);
    expect(fs.open).toHaveBeenCalledWith(
      '/dev/usb/lp1',
      constants.O_RDWR | constants.O_NONBLOCK | constants.O_NOFOLLOW,
    );
    await expect(openPrinter(printer)).rejects.toThrow('local USB printer binding');
  });

  it('refuses an unbound ID, a kind mismatch and ambiguous aliases', async () => {
    bind({ 7: labels });
    await expect(openPrinter(printer)).rejects.toThrow('local USB printer binding');
    bind({ 5: { ...labels, kind: 'signmaker' } });
    await expect(openPrinter(printer)).rejects.toThrow('local USB printer binding');
    bind({ desk: labels, spare: { ...labels, pid: '0102' } });
    await expect(openPrinter(printer)).rejects.toThrow('numeric IDs');
    expect(fs.readdir).not.toHaveBeenCalled();
  });

  it('never lets an app-provided serial resolve ambiguous hardware or override the local serial', async () => {
    fixture('TEST-A', 'TEST-B');
    bind({ 5: labels });
    await expect(openPrinter({ ...printer, serialNumber: 'TEST-A' })).rejects.toThrow('Multiple USB printers');
    expect(fs.open).not.toHaveBeenCalled();
    bind({ 5: { ...labels, serial: 'TEST-B' } });
    await (await openPrinter({ ...printer, serialNumber: 'TEST-A' })).close();
    expect(fs.open).toHaveBeenCalledWith('/dev/usb/lp1', expect.any(Number));
  });

  it('only opens a matching two-way printer and rechecks after hotplug', async () => {
    const { file, files } = fixture('TEST-A');
    bind({ 5: labels });
    const base = '/sys/class/usbmisc/lp0/device/';
    for (const attribute of ['bInterfaceClass', 'bInterfaceProtocol', '../idProduct', '../idVendor']) {
      const value = files.get(base + attribute)!;
      files.set(base + attribute, '01\n');
      await expect(openPrinter(printer)).rejects.toThrow('No matching');
      files.set(base + attribute, value);
    }
    expect(fs.open).not.toHaveBeenCalled();
    fs.open.mockImplementationOnce(async () => {
      files.set(base + '../idProduct', '0102\n');
      return file;
    });
    await expect(openPrinter(printer)).rejects.toThrow('No matching');
    expect(file.close).toHaveBeenCalledOnce();
  });

  it('handles short writes, backpressure, binary replies and an empty read timeout', async () => {
    const { file } = fixture('TEST-A');
    bind({ 5: labels });
    const link = await openPrinter(printer);
    const busy = Object.assign(new Error('Busy'), { code: 'EAGAIN' });
    file.write
      .mockRejectedValueOnce(busy)
      .mockResolvedValueOnce({ bytesWritten: 1 })
      .mockResolvedValueOnce({ bytesWritten: 2 });
    await link.write(Uint8Array.of(0, 255, 1));
    expect(file.write).toHaveBeenLastCalledWith(Uint8Array.of(255, 1));
    file.read.mockRejectedValue(busy);
    expect(await link.read(20)).toEqual(new Uint8Array());
    file.read.mockImplementationOnce(async (buffer: Uint8Array) => {
      buffer.set([0, 129]);
      return { bytesRead: 2 };
    });
    expect(await link.read(200)).toEqual(Uint8Array.of(0, 129));
    await link.close();
    expect(file.close).toHaveBeenCalledOnce();
  });

  it('bounds stuck operations and closes handles that arrive after the open deadline', async () => {
    vi.useFakeTimers();
    const { file } = fixture('TEST-A');
    bind({ 5: labels });
    const delayed = Promise.withResolvers<typeof file>();
    fs.open.mockReturnValueOnce(delayed.promise);
    const opening = expect(openPrinter(printer)).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(5000);
    await opening;
    delayed.resolve(file);
    await vi.advanceTimersByTimeAsync(0);
    expect(file.close).toHaveBeenCalledOnce();
    const link = await openPrinter(printer);
    const stuck = new Promise(() => {});
    file.write.mockReturnValueOnce(stuck);
    file.close.mockReturnValueOnce(stuck);
    const writing = expect(link.write(Uint8Array.of(1))).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(30_000);
    await writing;
    const closing = expect(link.close()).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(2000);
    await closing;
  });
});
