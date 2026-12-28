import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { PRINTER_PORT, printerAddress, ZEBRA_SERIAL } from '../shared/printers.js';
import {
  differences, PROFILE_NAME, zebraProblems, ZQ_NAME, type ZebraFleet, type ZebraPrinter,
  type ZebraRequest, type ZebraResult, type ZebraStatus, type ZebraTask,
} from '../shared/zebra.js';
import { fail, readBody, type AppEnv } from './context.js';
import type { DaemonEnv } from './daemon-auth.js';
import { requireHousehold } from './households.js';
import { isAdmin } from './invites.js';
import { updatePrinterAddress } from './printers.js';
import type { Database, Queries } from './storage.js';

const address = z.string().refine((value) => printerAddress(value) === value);
const serial = z.string().regex(ZEBRA_SERIAL);
const profile = z.string().regex(PROFILE_NAME);
const operation = z.strictObject({
  daemonId: z.int().positive(),
  request: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('inspect'), address }),
    z.strictObject({ action: z.literal('apply'), address, serial, name: z.string().regex(ZQ_NAME),
      profile: profile.nullable(), replace: z.boolean() }),
    z.strictObject({ action: z.enum(['restore', 'resend']), address, serial }),
  ]),
  sealed: z.string().length(344).regex(/^[A-Za-z0-9+/]{342}==$/).nullable(),
});
const announcement = z.strictObject({
  profiles: z.array(profile).max(32),
  publicKey: z.string().regex(/^[A-Za-z0-9+/=]{350,450}$/),
});
const percent = z.int().min(0).max(100).nullable();
const info = z.string().regex(/^[a-zA-Z0-9 ._+/()-]{1,64}$/);
const status = z.strictObject({
  serial, address, model: info, firmware: info, linkOs: info,
  network: z.enum(['ethernet', 'wifi', 'unknown']),
  paper: z.enum(['loaded', 'out', 'unknown']),
  battery: percent, signal: percent, managed: z.boolean(),
  restorePassword: z.boolean(), profile: profile.nullable(), waitingSince: z.int().nonnegative().nullable(),
  drift: z.array(z.enum(Object.keys(differences) as (keyof typeof differences)[])).max(10),
});
const report = z.strictObject({
  id: z.uuid().nullable(),
  result: z.union([
    z.strictObject({ status }),
    z.strictObject({ problem: z.enum(Object.keys(zebraProblems) as (keyof typeof zebraProblems)[]) }),
  ]),
});

interface PrinterRow {
  id: number;
  name: string;
  daemon_id: number;
  serial_number: string | null;
  connection: string;
  dpi: number;
  address: string;
  zebra_state: string | null;
}

interface Pending {
  id: string;
  request: ZebraRequest;
  take: () => ZebraTask | null;
  finish: (result: ZebraResult | { conflict: string }) => void;
}

async function record(tx: Queries, daemonId: number, data: ZebraStatus, request?: ZebraRequest) {
  if (request && (data.address !== request.address || ('serial' in request && data.serial !== request.serial))) {
    throw fail(409, zebraProblems.identity);
  }
  const matches = await tx.all<PrinterRow>(
    'SELECT * FROM printers WHERE serial_number = ? OR address = ?', data.serial, data.address,
  );
  const canEnroll = request?.action === 'inspect';
  const known = matches.find((row) => row.serial_number === data.serial);
  // The first check of a printer that was added by its address only.
  const printer = known ?? matches.find((row) => canEnroll && row.serial_number === null);
  const holder = matches.find((row) => row !== printer);
  if (!known && holder) {
    throw fail(409, `${data.address} is still listed for ${holder.name}. Enter the new address of ${holder.name} here first, or change it on the Label printer page.`);
  }
  if ((printer && (printer.daemon_id !== daemonId || printer.connection !== 'network' || printer.dpi !== 203)) ||
      (!canEnroll && !printer?.zebra_state)) throw fail(409, zebraProblems.conflict);
  const name = request?.action === 'apply' ? request.name : printer?.name ?? `ZQ-${data.serial.slice(-8)}`;
  const seenAt = Date.now();
  const snapshot = JSON.stringify({ ...data, seenAt });
  if (printer) {
    if (printer.address !== data.address) await updatePrinterAddress(tx, daemonId, printer.id, data.serial, data.address);
    await tx.run(`UPDATE printers SET name = ?, serial_number = ?, battery = ?, last_seen_at = ?, zebra_state = ?
                  WHERE id = ? AND daemon_id = ?`, name, data.serial, data.battery, seenAt, snapshot, printer.id, daemonId);
  } else {
    await tx.run(`INSERT INTO printers
      (name, daemon_id, kind, connection, address, port, serial_number, dpi, media, battery, last_seen_at, zebra_state)
      VALUES (?, ?, 'zebra', 'network', ?, ?, ?, 203, '2x1', ?, ?, ?)`,
      name, daemonId, data.address, PRINTER_PORT, data.serial, data.battery, seenAt, snapshot);
  }
}

export function zebraRoutes(db: Database) {
  const admin = new Hono<AppEnv>();
  const daemon = new Hono<DaemonEnv>();
  const hosts = new Map<number, z.infer<typeof announcement> & { seenAt: number }>();
  const pending = new Map<number, Pending>();
  const online = (id: number) => Date.now() - (hosts.get(id)?.seenAt ?? 0) < 30_000;

  admin.use('*', async (c, next) => {
    if (!await isAdmin(db, c.get('session').userId)) throw fail(403, 'Only an owner can manage printers.');
    return next();
  });

  admin.get('/', async (c) => {
    const available = await db.all<{ id: number; name: string }>(
      'SELECT id, name FROM print_daemons WHERE household_id = ? AND (key_hash IS NOT NULL OR public_key IS NOT NULL) ORDER BY name',
      requireHousehold(),
    );
    const rows = await db.all<PrinterRow>(`SELECT id, name, daemon_id, serial_number, address, zebra_state FROM printers
      WHERE kind = 'zebra' AND connection = 'network' AND zebra_state IS NOT NULL ORDER BY lower(name)`);
    const printers: ZebraPrinter[] = rows.flatMap((row) => {
      const current: ZebraStatus & { seenAt: number } = JSON.parse(row.zebra_state!);
      return row.serial_number === current.serial ? [
        { ...current, address: row.address, id: row.id, name: row.name, daemonId: row.daemon_id },
      ] : [];
    });
    return c.json<ZebraFleet>({
      hosts: available.map(({ id, name }) => ({
        id, name, online: online(id), profiles: hosts.get(id)?.profiles ?? [],
        publicKey: online(id) ? hosts.get(id)!.publicKey : null,
      })),
      printers,
    });
  });

  admin.post('/', async (c) => {
    const { daemonId, request, sealed } = await readBody(c, operation);
    if (sealed && request.action !== 'restore' && !(request.action === 'apply' && request.profile)) {
      throw fail(400, 'Choose a Wi-Fi profile.');
    }
    if (!online(daemonId) || !await db.first(
      'SELECT 1 FROM print_daemons WHERE id = ? AND household_id = ? AND (key_hash IS NOT NULL OR public_key IS NOT NULL)', daemonId, requireHousehold(),
    )) throw fail(409, 'The print host is offline.');
    if (request.action !== 'inspect' && !await db.first(
      `SELECT 1 FROM printers WHERE daemon_id = ? AND serial_number = ? AND address = ?
       AND connection = 'network' AND zebra_state IS NOT NULL`, daemonId, request.serial, request.address,
    )) throw fail(409, zebraProblems.identity);
    if (request.action === 'apply' && request.profile && !hosts.get(daemonId)?.profiles.includes(request.profile)) {
      throw fail(409, zebraProblems.profile);
    }
    if (request.action === 'apply' && await db.first(
      'SELECT 1 FROM printers WHERE lower(name) = lower(?) AND (serial_number IS NULL OR serial_number <> ?)',
      request.name, request.serial,
    )) throw fail(409, 'Choose a different printer name.');
    if (pending.has(daemonId)) throw fail(409, 'Another setup is in progress on this host.');
    const id = randomUUID();
    const result = await new Promise<Parameters<Pending['finish']>[0]>((resolve) => {
      const timer = setTimeout(() => finish({ problem: 'expired' }), 35_000);
      const finish: Pending['finish'] = (outcome) => {
        if (pending.get(daemonId)?.id !== id) return;
        clearTimeout(timer);
        pending.delete(daemonId);
        resolve(outcome);
      };
      const active: Pending = {
        id, request, finish,
        take() {
          active.take = () => null;
          return { id, request, sealed };
        },
      };
      pending.set(daemonId, active);
    });
    if ('conflict' in result) throw fail(409, result.conflict);
    if ('problem' in result) throw fail(409, zebraProblems[result.problem]);
    return c.json(result.status);
  });

  daemon.post('/poll', async (c) => {
    const id = c.get('daemonId');
    const hello = await readBody(c, announcement);
    const task = await db.transaction(async (tx) => {
      await c.get('authenticate')(tx);
      hosts.set(id, { ...hello, seenAt: Date.now() });
      return pending.get(id)?.take() ?? null;
    });
    return c.json({ task });
  });

  daemon.post('/result', async (c) => {
    const daemonId = c.get('daemonId');
    const { id, result } = await readBody(c, report);
    const active = id ? pending.get(daemonId) : undefined;
    if (id && active?.id !== id) throw fail(409, zebraProblems.expired);
    try {
      await db.transaction(async (tx) => {
        await c.get('authenticate')(tx);
        if ('status' in result) await record(tx, daemonId, result.status, active?.request);
      });
    } catch (error) {
      active?.finish(error instanceof HTTPException ? { conflict: error.message } : { problem: 'conflict' });
      // The other printer can belong to another station.
      if (error instanceof HTTPException && error.status === 409) throw fail(409, zebraProblems.conflict);
      throw error;
    }
    active?.finish(result);
    return c.json({ ok: true });
  });
  return { admin, daemon };
}
