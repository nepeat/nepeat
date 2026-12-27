import { networkInterfaces } from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';
import { type PrinterTarget } from '../shared/printers.js';
import type { Result } from '../shared/print-tape.js';
import type { DaemonApi, PairingNotice } from './api.js';
import { NO_NETWORKS, NoPrinterNetworks, type PrinterLink } from './link.js';
import { pairingLabel } from './pairing-label.js';
import { commands, inspect, print } from './protocol.js';

type Open = (printer: PrinterTarget) => Promise<PrinterLink>;
interface Claim {
  job: number;
  attempt: number;
  claim: string;
  length: number;
  picture: string;
  validFor: number;
}
type Report = Result & Pick<Claim, 'job' | 'attempt' | 'claim'> & { id: number };
type Target = PrinterTarget & { pending: boolean };
/** What else the station does with its printers. `away` has the IDs of those that did not answer. */
export interface Manager {
  poll(api: DaemonApi, printers: PrinterTarget[], open: Open, away: ReadonlySet<number>): Promise<void>;
  /** Tells the app where a printer is now. True when it was found. */
  follow(api: DaemonApi, printer: PrinterTarget, open: Open): Promise<boolean>;
}

function localAddress() {
  try {
    return Object.values(networkInterfaces()).flat().find((ip) => ip?.family === 'IPv4' && !ip.internal)?.address ?? '';
  } catch {
    return '';
  }
}

/** Prints on the first printer that is ready. False when none is. */
export async function printPairing(appUrl: string, notice: PairingNotice, local: PrinterTarget[], open: Open): Promise<boolean> {
  const label = 'code' in notice
    ? { ...notice, url: new URL(`/printer#pair=${notice.code}`, appUrl).href }
    : { ...notice, address: localAddress() };
  for (const printer of local) {
    if (printer.connection !== 'usb') continue;
    const link = await open(printer).catch(() => null);
    if (!link) continue;
    try {
      const state = await inspect(printer, link).catch(() => null);
      if (!state || state.problem) continue;
      const data = pairingLabel(label, printer.kind, printer.dpi);
      await print(printer, link, data, Date.now() + 15_000);
      return true;
    } finally {
      await link.close().catch(() => undefined);
    }
  }
  return false;
}

/**
 * A printer that is turned on together with the station is ready later than the station, so this tries for a while.
 * False when none was ready in time.
 */
export async function showPairing(
  appUrl: string, notice: PairingNotice, local: PrinterTarget[], open: Open, isPaired: () => boolean, wait = () => pause(5000),
): Promise<boolean> {
  const most = 'code' in notice ? 60 : 12;
  for (let tries = 0; tries < most && local.length > 0 && !isPaired(); tries++) {
    if (await printPairing(appUrl, notice, local, open)) return true;
    await wait();
  }
  return isPaired() || local.length === 0;
}

async function runJob(printer: PrinterTarget, link: PrinterLink, job: Claim, asked: number): Promise<Result> {
  const deadline = asked + Math.min(job.validFor, 15_000);
  if (!Number.isFinite(deadline) || Date.now() >= deadline) {
    return { outcome: 'returned', problem: 'The print request timed out' };
  }
  let data;
  try {
    data = commands(printer, job.length, job.picture);
  } catch {
    return { outcome: 'failed', problem: 'The picture does not fit this printer' };
  }
  try {
    return await print(printer, link, data, deadline);
  } catch {
    return { outcome: 'unclear', problem: 'The printer disconnected during the job' };
  }
}

const unreachable = ({ connection }: PrinterTarget) => ({
  problem: connection === 'network'
    ? 'Cannot reach this Zebra. Check the address, allowed network and power.'
    : 'Cannot reach this USB printer. Check its cable and daemon USB settings.',
  serialNumber: null, battery: null,
});

export function worker(api: DaemonApi, open: Open, manager?: Manager) {
  const nextCheck = new Map<number, number>();
  /** Trying these takes seconds each, and a cart is off most of the time. So they are tried beside the others. */
  const away = new Set<number>();
  let isLooking = false;
  let unsaved: Report | undefined;
  const save = async () => {
    if (!unsaved) return;
    const result = await api<{ saved: boolean }>('result', unsaved);
    if (!result.saved) throw new Error('The app did not save the result');
    unsaved = undefined;
  };
  const isDue = ({ id, pending, online }: Target) => pending || !online || (nextCheck.get(id) ?? 0) <= Date.now();
  const read = async (printer: Target) => {
    nextCheck.set(printer.id, Date.now() + 30_000);
    const unavailable = unreachable(printer);
    const link = await open(printer).catch((error: unknown) => {
      if (error instanceof NoPrinterNetworks) unavailable.problem = NO_NETWORKS;
      return null;
    });
    const reading = link && await inspect(printer, link).catch(() => null);
    const isElsewhere = !reading || (printer.serialNumber && reading.serialNumber && reading.serialNumber !== printer.serialNumber);
    if (isElsewhere) away.add(printer.id);
    else away.delete(printer.id);
    return { link, reading: reading ?? unavailable, isReady: !!reading && !reading.problem };
  };
  const visit = async (printer: Target) => {
    const { id, address, dpi, pending } = printer;
    const { link, reading, isReady } = await read(printer);
    try {
      const take = isReady && pending;
      const asked = Date.now();
      const { job } = await api<{ job: Claim | null }>('status', { id, address, dpi, ...reading, take });
      if (!take || !job || !link) return false;
      const result = await runJob(printer, link, job, asked);
      unsaved = { id, job: job.job, attempt: job.attempt, claim: job.claim, ...result };
      await save();
      return result.outcome === 'printed';
    } finally {
      await link?.close().catch(() => undefined);
    }
  };
  const look = async (printers: Target[]) => {
    for (const printer of printers) {
      const { id, address, dpi } = printer;
      if (isDue(printer)) {
        const { link, reading } = await read(printer);
        await link?.close().catch(() => undefined);
        // The next round visits one that is back, and takes its label.
        if (!away.has(id)) continue;
        await api('status', { id, address, dpi, ...reading, take: false }).catch(() => undefined);
      }
      if (await manager?.follow(api, printer, open)) away.delete(id);
    }
  };
  return async () => {
    const printers = await api<Target[]>('poll', {});
    if (unsaved && !printers.some((p) => p.id === unsaved?.id)) unsaved = undefined;
    await save();
    await manager?.poll(api, printers, open, away);
    let printed = false;
    for (const printer of printers) {
      if (!away.has(printer.id) && isDue(printer) && await visit(printer)) printed = true;
    }
    if (!isLooking && away.size) {
      isLooking = true;
      void look(printers.filter(({ id }) => away.has(id))).catch(() => undefined).finally(() => { isLooking = false; });
    }
    return printed;
  };
}
