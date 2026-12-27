import { networkInterfaces } from 'node:os';
import { type PrinterTarget } from '../shared/printers.js';
import type { Result } from '../shared/print-tape.js';
import type { DaemonApi, PairingNotice } from './api.js';
import type { PrinterLink } from './link.js';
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

export async function printPairing(appUrl: string, notice: PairingNotice, local: PrinterTarget[], open: Open) {
  const address = Object.values(networkInterfaces()).flat().find((ip) => ip?.family === 'IPv4' && !ip.internal)?.address ?? '';
  const label = 'code' in notice
    ? { ...notice, url: new URL(`/printer#pair=${notice.code}`, appUrl).href }
    : { ...notice, address };
  for (const printer of local) {
    if (printer.connection !== 'usb') continue;
    const link = await open(printer).catch(() => null);
    if (!link) continue;
    try {
      const state = await inspect(printer, link).catch(() => null);
      if (!state || state.problem) continue;
      const data = pairingLabel(label, printer.kind, printer.dpi);
      await print(printer, link, data, Date.now() + 15_000);
      return;
    } finally {
      await link.close().catch(() => undefined);
    }
  }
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

export function worker(api: DaemonApi, open: Open) {
  const nextCheck = new Map<number, number>();
  let unsaved: Report | undefined;
  const save = async () => {
    if (!unsaved) return;
    const result = await api<{ saved: boolean }>('result', unsaved);
    if (!result.saved) throw new Error('The app did not save the result');
    unsaved = undefined;
  };
  const visit = async (printer: Target) => {
    const { id, address, dpi, pending } = printer;
    if (!pending && printer.online && (nextCheck.get(id) ?? 0) > Date.now()) return false;
    nextCheck.set(id, Date.now() + 30_000);
    const link = await open(printer).catch(() => null);
    try {
      const reading = link && await inspect(printer, link).catch(() => null);
      const take = !!reading && !reading.problem && pending;
      const asked = Date.now();
      const status = reading ?? {
        problem: printer.connection === 'network'
          ? 'Cannot reach this Zebra. Check the address, allowed network and power.'
          : 'Cannot reach this USB printer. Check its cable and daemon USB settings.',
        serialNumber: null, battery: null,
      };
      const { job } = await api<{ job: Claim | null }>('status', { id, address, dpi, ...status, take });
      if (!take || !job || !link) return false;
      const result = await runJob(printer, link, job, asked);
      unsaved = { id, job: job.job, attempt: job.attempt, claim: job.claim, ...result };
      await save();
      return result.outcome === 'printed';
    } finally {
      await link?.close().catch(() => undefined);
    }
  };
  return async (manage?: (api: DaemonApi, printers: PrinterTarget[], open: Open) => Promise<void>) => {
    const printers = await api<Target[]>('poll', {});
    if (unsaved && !printers.some((p) => p.id === unsaved?.id)) unsaved = undefined;
    await save();
    if (manage) await manage(api, printers, open);
    let printed = false;
    for (const printer of printers) {
      if (await visit(printer)) printed = true;
    }
    return printed;
  };
}
