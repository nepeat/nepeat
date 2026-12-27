import { once } from 'node:events';
import { isIPv4, Socket } from 'node:net';
import { PRINTER_PORT, type PrinterTarget } from '../shared/printers.js';
import { readWithin, within } from './transport-timeout.js';
import { openUsb } from './usb.js';
export { pairingPrinters } from './usb.js';

export interface PrinterLink {
  write(data: Uint8Array): Promise<void>;
  read(timeoutMs: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

const PRIVATE = '10.0.0.0/8,172.16.0.0/12,192.168.0.0/16';
const ipNumber = (ip: string) => ip.split('.').reduce((n, octet) => n * 256 + Number(octet), 0);

function subnet(cidr: string) {
  const [ip, bits] = cidr.split('/');
  const prefix = Number(bits);
  if (!ip || !isIPv4(ip) || !Number.isInteger(prefix) || prefix < 1 || prefix > 32 || `${ip}/${prefix}` !== cidr)
    return null;
  const start = ipNumber(ip);
  const size = 2 ** (32 - prefix);
  return start % size === 0 ? { start, end: start + size - 1 } : null;
}

const LOCAL = `${PRIVATE},127.0.0.0/8`.split(',').map((cidr) => subnet(cidr)!);

export const NO_NETWORKS = 'No printer addresses are listed on this station. Set printerNetworks to use a network printer.';
/** The person who runs the station has to list this printer's address. */
export class UnlistedAddress extends Error {}

export function isAllowedAddress(address: string): boolean {
  if (typeof address !== 'string' || !isIPv4(address)) return false;
  const networks = process.env['BINV_PRINTER_NETWORKS'];
  if (!networks) return false;
  const ip = ipNumber(address);
  let allowed = false;
  for (const cidr of networks.split(',')) {
    const range = subnet(cidr);
    if (!range || !LOCAL.some(({ start, end }) => start <= range.start && range.end <= end)) return false;
    if (range.start <= ip && ip <= range.end) allowed = true;
  }
  return allowed;
}

export async function openPrinter(printer: PrinterTarget): Promise<PrinterLink> {
  if (printer.connection === 'usb') return openUsb(printer);
  if (printer.connection === 'network' && !process.env['BINV_PRINTER_NETWORKS']) throw new UnlistedAddress(NO_NETWORKS);
  const { address, port } = printer;
  if (
    printer.connection !== 'network' ||
    printer.kind !== 'zebra' ||
    !address ||
    !isIPv4(address) ||
    port !== PRINTER_PORT
  ) {
    throw new Error('Not an allowed printer address or port');
  }
  if (!isAllowedAddress(address)) {
    throw new UnlistedAddress(`${address} is not on the station’s address list. Check its printerNetworks setting.`);
  }

  const socket = new Socket();
  const disconnected = new AbortController();
  const stop = () => disconnected.abort(new Error('Printer disconnected'));
  socket.once('close', stop);
  socket.once('end', stop);
  socket.on('error', stop);
  try {
    socket.connect({ host: address, family: 4, port });
    await once(socket, 'connect', { signal: AbortSignal.timeout(5000) });
  } catch (error) {
    socket.destroy();
    throw error;
  }
  return {
    async write(data) {
      disconnected.signal.throwIfAborted();
      try {
        await within(
          30_000,
          () =>
            new Promise<void>((resolve, reject) => {
              socket.write(data, (error) => (error ? reject(error) : resolve()));
            }),
        );
      } catch (error) {
        socket.destroy();
        throw error;
      }
    },
    read(timeoutMs) {
      return readWithin(timeoutMs, async (timeout) => {
        const signal = AbortSignal.any([timeout, disconnected.signal]);
        while (true) {
          const data: Buffer | null = socket.read();
          if (data) return data;
          signal.throwIfAborted();
          await once(socket, 'readable', { signal });
        }
      });
    },
    async close() {
      stop();
      socket.destroy();
    },
  };
}
