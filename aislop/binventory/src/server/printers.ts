import { Hono } from 'hono';
import { z } from 'zod';
import {
  BROWSER_PRINTER, PRINTER_PORT, printerAddress, printerVersion, ZEBRA_SERIAL,
  type PrintDaemon, type PrinterTarget,
} from '../shared/printers.js';
import { fail, readBody, type AppEnv } from './context.js';
import { daemonAdmin } from './daemon-auth.js';
import { requireHousehold } from './households.js';
import { isAdmin } from './invites.js';
import type { Database, Queries } from './storage.js';

const ONLINE_FOR = 60_000;
const name = z.string().trim().min(1).max(60);
const printerInput = z.strictObject({
  id: z.int().positive().optional(),
  version: z.string().max(1024).optional(),
  name,
  kind: z.enum(['signmaker', 'zebra']),
  connection: z.enum(['network', 'usb']),
  daemonId: z.int().positive(),
  address: z.string().trim().refine((value) => !!printerAddress(value), 'Enter an IPv4 address').nullable(),
  dpi: z.literal([203, 300]),
  serialNumber: z.string().trim().toUpperCase().regex(ZEBRA_SERIAL).nullable(),
});

export const getPrinters = async (db: Queries, now: number, daemonId?: number): Promise<PrinterTarget[]> => {
  const rows = await db.all<Omit<PrinterTarget, 'online'> & { seen: number | null; active: number }>(
    `SELECT p.id, p.name, p.kind, p.connection, p.address, p.port, p.dpi, p.media, p.problem, p.battery,
            p.daemon_id AS "daemonId", p.serial_number AS "serialNumber", p.last_seen_at AS seen,
            CASE WHEN d.key_hash IS NULL AND d.public_key IS NULL THEN 0 ELSE 1 END AS active
     FROM printers p LEFT JOIN print_daemons d ON d.id = p.daemon_id AND d.household_id = ?
     ${daemonId === undefined ? '' : 'WHERE p.daemon_id = ?'} ORDER BY p.id`,
    requireHousehold(), ...(daemonId === undefined ? [] : [daemonId]),
  );
  return rows.map(({ seen, active, ...target }) => {
    const online = !!active && seen !== null && seen >= now - ONLINE_FOR;
    if (target.connection === 'browser' || online) return { ...target, online };
    return { ...target, online, problem: active ? 'Waiting for the print daemon' : 'The daemon’s access was revoked', battery: null };
  });
};

export async function getPrinter(db: Queries, id: number) {
  const printer = (await getPrinters(db, Date.now())).find((printer) => printer.id === id);
  if (!printer) throw fail(404, 'Choose a printer that is still here.');
  return printer;
}

export async function printerSettings(db: Queries, userId: number, now: number) {
  const admin = await isAdmin(db, userId);
  const daemons = admin ? await db.all<Omit<PrintDaemon, 'online' | 'revoked'> & { revoked: number }>(
    `SELECT id, name, last_seen_at AS "lastSeenAt", auth_method AS method,
            CASE WHEN key_hash IS NULL AND public_key IS NULL THEN 1 ELSE 0 END AS revoked
     FROM print_daemons WHERE household_id = ? ORDER BY name`, requireHousehold(),
  ) : [];
  const user = await db.first<{ printer_id: number | null }>(
    'SELECT printer_id FROM members WHERE user_id = ? AND household_id = ?', userId, requireHousehold(),
  );
  const printers = await getPrinters(db, now);
  return {
    isAdmin: admin,
    lastPrinterId: user?.printer_id ?? BROWSER_PRINTER,
    printers: admin ? printers : printers.map((p) => ({ ...p, serialNumber: null })),
    daemons: daemons.map((d) => ({
      ...d, revoked: !!d.revoked, online: !d.revoked && d.lastSeenAt !== null && d.lastSeenAt >= now - ONLINE_FOR,
    })),
  };
}

interface Listed {
  id: number;
  name: string;
  daemon_id: number | null;
  address: string | null;
  serial_number: string | null;
}

/**
 * Two Zebras of one daemon can trade addresses, as they do when the router gives them out again. The other one gets the
 * old address of this one. No label goes to the wrong printer, because each is asked for its serial number first.
 */
async function checkAddress(db: Queries, id: number, address: string | null, serial: string | null) {
  const others = await db.all<Listed>(
    'SELECT id, name, daemon_id, address, serial_number FROM printers WHERE id <> ? AND (address = ? OR serial_number = ?)', id, address, serial,
  );
  const same = others.find((other) => serial !== null && other.serial_number === serial);
  if (same) throw fail(409, `This printer is already listed as ${same.name}. Change that one instead.`);
  const [holder] = others;
  if (!holder) return;
  const own = await db.first<Listed>('SELECT id, name, daemon_id, address, serial_number FROM printers WHERE id = ?', id);
  if (!own?.address || !own.serial_number || own.serial_number !== serial || !holder.serial_number || own.daemon_id !== holder.daemon_id) {
    throw fail(409, `${address} is still listed for ${holder.name}. Give ${holder.name} its new address first.`);
  }
  await db.run('UPDATE printers SET address = ? WHERE id = ?', `moving from ${own.address}`, id);
  await db.run('UPDATE printers SET address = ?, last_seen_at = NULL, problem = NULL WHERE id = ?', own.address, holder.id);
}

export async function setPrinterAddress(db: Database, daemonId: number, id: number, serial: string, address: string) {
  return db.transaction((tx) => updatePrinterAddress(tx, daemonId, id, serial, address));
}

export async function updatePrinterAddress(tx: Queries, daemonId: number, id: number, serial: string, address: string) {
  if (printerAddress(address) !== address || !ZEBRA_SERIAL.test(serial)) throw fail(400, 'Check the printer address and serial number.');
  await checkAddress(tx, id, address, serial);
  const saved = await tx.first(
    `UPDATE printers SET address = ?, last_seen_at = NULL, problem = NULL
     WHERE daemon_id = ? AND id = ? AND connection = 'network' AND serial_number = ? RETURNING id`,
    address, daemonId, id, serial,
  );
  if (!saved) throw fail(409, 'The printer has changed. Check it again.');
}

async function savePrinter(db: Queries, input: z.output<typeof printerInput>) {
  const { id, name, kind, connection, address, daemonId, dpi, serialNumber } = input;
  const network = connection === 'network';
  if (network !== !!address || (kind === 'signmaker' && (network || dpi !== 203 || serialNumber))) {
    throw fail(400, 'Choose USB and 203 dpi for the SignMaker. Only network Zebras have an IP address.');
  }
  const active = await db.first(
    'SELECT 1 FROM print_daemons WHERE id = ? AND household_id = ? AND (key_hash IS NOT NULL OR public_key IS NOT NULL)', daemonId, requireHousehold(),
  );
  if (!active) throw fail(400, 'Choose a daemon that still has access.');
  if (await db.first('SELECT 1 FROM printers WHERE lower(name) = lower(?) AND id <> ?', name, id ?? 0)) {
    throw fail(409, 'Choose a different printer name.');
  }
  await checkAddress(db, id ?? 0, address, serialNumber);
  const port = network ? PRINTER_PORT : null;
  if (id) {
    const old = await getPrinter(db, id);
    if (input.version !== undefined && input.version !== printerVersion(old)) throw fail(409, 'This printer changed. Open it again to check its settings.');
    if (id === BROWSER_PRINTER || old.kind !== kind || (old.serialNumber && old.serialNumber !== serialNumber)) {
      throw fail(409, 'Add a different printer instead of changing its identity.');
    }
    const busy = await db.first(
      `SELECT 1 FROM print_jobs WHERE printer_id = ? AND state IN ('waiting', 'printing', 'unclear', 'failed')`, id,
    );
    if (busy && (old.dpi !== dpi || (!old.serialNumber && (old.address !== address || old.daemonId !== daemonId)))) {
      throw fail(409, 'Finish or move this printer’s jobs before changing its setup.');
    }
    await db.run(
      `UPDATE printers SET name = ?, daemon_id = ?, connection = ?, address = ?, port = ?, dpi = ?, serial_number = ?,
       last_seen_at = NULL, problem = NULL, battery = NULL WHERE id = ?`,
      name, daemonId, connection, address, port, dpi, serialNumber, id,
    );
    return getPrinter(db, id);
  }
  const added = await db.first<{ id: number }>(
    `INSERT INTO printers (name, daemon_id, kind, connection, address, port, dpi, media, serial_number)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    name, daemonId, kind, connection, address, port, dpi, kind === 'signmaker' ? 'tape' : '2x1', serialNumber,
  );
  return getPrinter(db, added!.id);
}

export function printerRoutes(db: Database) {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    if (!(await isAdmin(db, c.get('session').userId))) throw fail(403, 'Only owners can set up printers.');
    return next();
  });
  app.route('/daemons', daemonAdmin(db));
  app.post('/printers', async (c) => {
    const input = await readBody(c, printerInput);
    return c.json(await db.transaction((tx) => savePrinter(tx, input)));
  });
  return app;
}
