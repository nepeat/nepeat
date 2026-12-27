import { lookup } from 'node:dns/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { PRINTER_PORT, printerAddress, type PrinterTarget, ZEBRA_SERIAL } from '../shared/printers.js';
import { type ZebraRequest, type ZebraResult, type ZebraTask, ZQ_NAME } from '../shared/zebra.js';
import type { DaemonApi } from './api.js';
import type { PrinterLink } from './link.js';
import { LinkOS, ZebraError } from './zebra-link.js';
import { hostName, passwordEnvelope, readProfiles, type ZebraConfig } from './zebra-profiles.js';
import { configure, ZebraStore } from './zebra-setup.js';

type Open = (target: PrinterTarget) => Promise<PrinterLink>;

function target(address: string, serialNumber: string | null): PrinterTarget {
  return {
    id: 0, name: 'ZQ610', kind: 'zebra', connection: 'network', daemonId: null, address, port: PRINTER_PORT,
    serialNumber, dpi: 203, media: '2x1', problem: null, battery: null, online: false,
  };
}

function checkRequest(request: ZebraRequest, printers: PrinterTarget[], config: ZebraConfig, allowed: (ip: string) => boolean) {
  if (!['apply', 'restore', 'resend', 'inspect'].includes(request.action) ||
      typeof request.address !== 'string' || printerAddress(request.address) !== request.address) throw new ZebraError('identity');
  if (!allowed(request.address)) throw new ZebraError('unlisted');
  if (request.action === 'inspect') return;
  if (!ZEBRA_SERIAL.test(request.serial) || !printers.some((printer) => printer.kind === 'zebra' &&
      printer.connection === 'network' && printer.address === request.address && printer.serialNumber === request.serial &&
      printer.port === PRINTER_PORT && printer.dpi === 203)) throw new ZebraError('identity');
  if (request.action === 'apply') {
    if (typeof request.name !== 'string' || !ZQ_NAME.test(request.name)) throw new ZebraError('profile');
    if (request.profile !== null && !config.profiles.some((p) => p.name === request.profile)) throw new ZebraError('profile');
  }
}

const lookupAddress = async (name: string) => (await lookup(name, { family: 4 })).address;

export class ZebraManager {
  private envelope = passwordEnvelope();
  private readonly next = new Map<string, number>();
  private readonly nextSearch = new Map<string, number>();

  constructor(
    private readonly allowed: (ip: string) => boolean,
    private readonly store = new ZebraStore(join(process.env['BINV_ZEBRA_STATE_DIR'] ?? process.env['BINV_STATE_DIR'] ??
      join(homedir(), '.local/state/binventory'), 'zebra')),
    private readonly profiles = process.env['BINV_ZEBRA_PROFILES_FILE'],
    private readonly resolve = lookupAddress,
  ) {}

  async poll(api: DaemonApi, printers: PrinterTarget[], open: Open, away?: ReadonlySet<number>) {
    const config = await readProfiles(this.profiles).catch(() => null);
    const { task } = await api<{ task: ZebraTask | null }>('zebra/poll', {
      profiles: config?.profiles.map((profile) => profile.name) ?? [],
      publicKey: this.envelope.publicKey,
    });
    if (task) {
      let result: ZebraResult;
      try {
        if (!config) throw new ZebraError('profile');
        checkRequest(task.request, printers, config, this.allowed);
        await this.checkFixedAddress(task.request, printers, config);
        const password = this.envelope.open(task);
        if (task.sealed) this.envelope = passwordEnvelope();
        const status = await this.run(open, config, task.request, password);
        result = { status };
        this.next.set(status.serial, Date.now() + (status.waitingSince ? 3000 : 15_000));
      } catch (error) {
        result = { problem: error instanceof ZebraError ? error.problem : 'offline' };
      }
      await api('zebra/result', { id: task.id, result });
      if ('status' in result) {
        const current = printers.find((p) => p.connection === 'network' && p.serialNumber === result.status.serial);
        if (current) current.address = result.status.address;
      }
      return;
    }
    if (!config) return;
    if (away) await this.check(api, config, printers.filter(({ id }) => !away.has(id)), open, this.next, false);
    else await this.check(api, config, printers, open, this.next, true);
  }

  /** Looks for a printer at every address that it may have now. True when it was found. */
  async follow(api: DaemonApi, printer: PrinterTarget, open: Open): Promise<boolean> {
    const config = await readProfiles(this.profiles).catch(() => null);
    return !!config && this.check(api, config, [printer], open, this.nextSearch, true);
  }

  private async check(
    api: DaemonApi, config: ZebraConfig, printers: PrinterTarget[], open: Open, next: Map<string, number>, everywhere: boolean,
  ): Promise<boolean> {
    for (const printer of printers) {
      const serial = printer.serialNumber;
      if (!serial || !ZEBRA_SERIAL.test(serial) || printer.kind !== 'zebra' || printer.connection !== 'network' ||
          !printer.address || (next.get(serial) ?? 0) > Date.now()) continue;
      next.set(serial, Date.now() + 30_000);
      const state = await this.store.load(serial).catch(() => null);
      if (!state) continue;
      const profile = config.profiles.find((p) => p.name === state.profile);
      const waiting = state.waitingSince && Date.now() - state.waitingSince < 120_000;
      const known = everywhere ? [printer.address, state.ethernet, state.wifi] : [printer.address];
      if (everywhere && profile && profile.ipv4 !== 'dhcp') known.push(profile.ipv4.address);
      if (everywhere && profile?.ipv4 === 'dhcp' && config.dhcpDomain) {
        const found = await this.resolve(`${hostName(serial)}.${config.dhcpDomain}.`).catch(() => null);
        if (found) known.push(found);
      }
      if (waiting) next.set(serial, Date.now() + 4000);
      for (const address of new Set(known)) {
        if (!address || printerAddress(address) !== address || !this.allowed(address)) continue;
        const status = await this.run(open, config, { action: 'inspect', address }, undefined, serial).catch(() => null);
        if (!status) continue;
        await api('zebra/result', { id: null, result: { status } });
        printer.address = status.address;
        return true;
      }
      return false;
    }
    return false;
  }

  private async checkFixedAddress(request: ZebraRequest, printers: PrinterTarget[], config: ZebraConfig) {
    if (request.action !== 'apply' && request.action !== 'resend') return;
    const name = request.action === 'apply' ? request.profile : (await this.store.load(request.serial))?.profile;
    const ip = config.profiles.find((p) => p.name === name)?.ipv4;
    if (!ip || ip === 'dhcp') return;
    if (!this.allowed(ip.address)) throw new ZebraError('profile');
    for (const printer of printers) {
      if (printer.serialNumber === request.serial) continue;
      if (printer.address === ip.address) throw new ZebraError('conflict');
      if (!printer.serialNumber || printer.kind !== 'zebra') continue;
      const other = await this.store.load(printer.serialNumber);
      const assigned = config.profiles.find((p) => p.name === other?.profile)?.ipv4;
      if (assigned && assigned !== 'dhcp' && assigned.address === ip.address) throw new ZebraError('conflict');
    }
  }

  private async run(open: Open, config: ZebraConfig, request: ZebraRequest, password?: string, follow?: string) {
    const serial = 'serial' in request ? request.serial : follow;
    const connection = await open(target(request.address, serial ?? null));
    try {
      return await configure(new LinkOS(connection), config, this.store, request, password, follow);
    } finally {
      await connection.close();
    }
  }
}
