import { constants } from 'node:fs';
import { open, readdir, readFile, type FileHandle } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PrinterTarget } from '../shared/printers.js';
import type { PrinterLink } from './link.js';
import { readWithin, within } from './transport-timeout.js';

interface Binding {
  name: string;
  id: number | null;
  kind: PrinterTarget['kind'];
  dpi: PrinterTarget['dpi'];
  vid: string;
  pid: string;
  serial: string | null;
}

function bindings(): Binding[] {
  const config: Record<string, Partial<Binding>> = JSON.parse(process.env['BINV_USB_BINDINGS'] ?? '{}');
  const hex = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{4}$/.test(value);
  return Object.entries(config).map(([name, { kind, vid, pid, dpi = 203, serial = null }]) => {
    const id = /^[1-9]\d*$/.test(name) ? Number(name) : null;
    if (
      (id === null ? !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name) : !Number.isSafeInteger(id)) ||
      (kind !== 'zebra' && kind !== 'signmaker') ||
      (dpi !== 203 && !(kind === 'zebra' && dpi === 300)) ||
      !hex(vid) ||
      !hex(pid) ||
      (serial !== null && (typeof serial !== 'string' || !serial))
    )
      throw new Error('Invalid local USB printer binding');
    return { name, id, kind, vid, pid, dpi, serial };
  });
}

export function pairingPrinters(): PrinterTarget[] {
  return bindings().map(({ name, id, kind, dpi }, index) => ({
    id: id ?? -(index + 1),
    name,
    kind,
    dpi,
    connection: 'usb',
    serialNumber: null,
    media: kind === 'zebra' ? '2x1' : 'tape',
    daemonId: null,
    address: null,
    port: null,
    battery: null,
    online: false,
    problem: null,
  }));
}

function bindingFor(printer: PrinterTarget): Binding {
  const all = bindings();
  const matching = all.filter(({ kind }) => kind === printer.kind);
  const alias = matching.length === 1 && matching[0]!.id === null ? matching[0] : undefined;
  const binding = all.find(({ id }) => id !== null && id === printer.id) ?? alias;
  if (!Number.isSafeInteger(printer.id) || !binding || binding.kind !== printer.kind || binding.dpi !== printer.dpi) {
    throw new Error('No matching local USB printer binding; use numeric IDs for multiple printers of the same kind');
  }
  return binding;
}

const SYS = '/sys/class/usbmisc';

async function findPrinter(binding: Binding): Promise<string> {
  const names = await readdir(SYS);
  const matches = [];
  for (const name of names) {
    if (!/^lp\d+$/.test(name)) continue;
    const attribute = async (path: string) =>
      (await readFile(`${SYS}/${name}/device/${path}`, 'utf8')).replace(/\n$/, '');
    if ((await attribute('bInterfaceClass')) !== '07' || (await attribute('bInterfaceProtocol')) !== '02') continue;
    if ((await attribute('../idVendor')) !== binding.vid || (await attribute('../idProduct')) !== binding.pid) continue;
    if (binding.serial !== null) {
      const serial = await attribute('../serial').catch((error) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (serial !== binding.serial) continue;
    }
    matches.push(name);
  }
  if (matches.length > 1) throw new Error('Multiple USB printers match this binding; set a unique USB serial number');
  const match = matches[0];
  if (!match) throw new Error('No matching two-way USB printer found');
  return match;
}

async function retryBusy<T>(signal: AbortSignal, io: () => Promise<T>): Promise<T> {
  while (true) {
    signal.throwIfAborted();
    try {
      return await io();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error;
      await sleep(10, undefined, { signal });
    }
  }
}

function usbLink(file: FileHandle): PrinterLink {
  return {
    async write(data) {
      await within(30_000, async (signal) => {
        for (let offset = 0; offset < data.length;) {
          const { bytesWritten } = await retryBusy(signal, () => file.write(data.subarray(offset)));
          if (!bytesWritten) throw new Error('USB printer did not accept the data');
          offset += bytesWritten;
        }
      });
    },
    async read(timeoutMs) {
      return readWithin(timeoutMs, async (signal) => {
        const buffer = new Uint8Array(4096);
        const { bytesRead } = await retryBusy(signal, () => file.read(buffer));
        return buffer.subarray(0, bytesRead);
      });
    },
    close: () => within(2000, () => file.close()),
  };
}

export async function openUsb(printer: PrinterTarget): Promise<PrinterLink> {
  const binding = bindingFor(printer);
  return within(5000, async (signal) => {
    const name = await findPrinter(binding);
    signal.throwIfAborted();
    const file = await open(`/dev/usb/${name}`, constants.O_RDWR | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      signal.throwIfAborted();
      if ((await findPrinter(binding)) !== name) throw new Error('USB printer changed while opening');
      signal.throwIfAborted();
      return usbLink(file);
    } catch (error) {
      await file.close();
      throw error;
    }
  });
}
