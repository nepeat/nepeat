import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { FRESH_MILLISECONDS, OUTCOMES } from '../shared/printing.js';
import { SMALL_LENGTH, STATION_LENGTHS_HEADER, ZEBRA_SERIAL, type PrinterTarget } from '../shared/printers.js';
import { fail, readBody } from './context.js';
import { daemonAuth } from './daemon-auth.js';
import { getPrinters } from './printers.js';
import { expireClaims } from './printing.js';
import { labelPrinted } from './suggestion-state.js';
import type { Database, Queries } from './storage.js';

const problem = z.string().trim().min(1).max(250).nullable();
const statusInput = z.strictObject({
  id: z.int().positive(),
  address: z.string().max(15).nullable(),
  dpi: z.literal([203, 300]),
  serialNumber: z.string().regex(ZEBRA_SERIAL).nullable(),
  battery: z.int().min(0).max(100).nullable(),
  problem,
  take: z.boolean(),
});
const resultInput = z.strictObject({
  id: z.int().positive(),
  job: z.int().positive(),
  attempt: z.int().positive(),
  claim: z.uuid(),
  outcome: z.enum(OUTCOMES),
  problem,
});

async function readyPrinter(db: Queries, daemonId: number, status: z.output<typeof statusInput>, now: number) {
  const { id, address, dpi, serialNumber, battery } = status;
  const printer = (await getPrinters(db, now, daemonId)).find((p) => p.id === id);
  if (!printer || printer.address !== address || printer.dpi !== dpi) throw fail(409, 'Check the printer again.');
  let problem = status.problem;
  let serial = printer.serialNumber;
  if (printer.kind === 'zebra') {
    if (serialNumber && serial && serial !== serialNumber) problem = 'A different Zebra answered. Check the address.';
    if (!serialNumber && !problem) problem = 'The Zebra did not report its serial number.';
    if (!serial && serialNumber && !problem) {
      const other = await db.first('SELECT id FROM printers WHERE serial_number = ?', serialNumber);
      if (other) problem = 'This Zebra is already paired. Update the address of the existing printer.';
      else serial = serialNumber;
    }
  }
  await db.run('UPDATE printers SET last_seen_at = ?, problem = ?, battery = ?, serial_number = ? WHERE id = ?',
    now, problem, battery, serial, id);
  return status.take && !problem ? printer : null;
}

async function claim(db: Queries, printer: PrinterTarget, now: number, canPrintSmall: boolean) {
  const job = await db.first<{ job: number; attempt: number; length: number; picture: string; asked_at: number }>(
    `SELECT id AS job, attempt, length, picture, asked_at FROM print_jobs
     WHERE printer_id = ?1 AND state = 'waiting' AND asked_at >= ?2
       AND NOT EXISTS (SELECT 1 FROM print_jobs WHERE printer_id = ?1 AND state IN ('printing','unclear'))
     ORDER BY CASE WHEN length = ?3 THEN 1 ELSE 0 END, id LIMIT 1`, printer.id, now - FRESH_MILLISECONDS, canPrintSmall ? 0 : SMALL_LENGTH,
  );
  if (!job) return null;
  if (job.length === SMALL_LENGTH && !canPrintSmall) {
    await db.run('UPDATE printers SET problem = ? WHERE id = ?', 'Update the print station for Small labels.', printer.id);
    return null;
  }
  const token = randomUUID();
  await db.run("UPDATE print_jobs SET state = 'printing', changed_at = ?, page = ?, computer = NULL WHERE id = ?", now, token, job.job);
  const { asked_at, ...label } = job;
  return { ...label, claim: token, validFor: asked_at + FRESH_MILLISECONDS - now };
}

export function daemonRoutes(db: Database, publicUrl: string, trustTraefik?: boolean) {
  const app = daemonAuth(db, publicUrl, trustTraefik);
  app.post('/poll', async (c) => {
    const daemonId = c.get('daemonId');
    const now = Date.now();
    const printers = await db.transaction(async (tx) => {
      await c.get('authenticate')(tx);
      await expireClaims(tx, now);
      const waiting = await tx.all<{ printer_id: number }>(
        `SELECT DISTINCT j.printer_id FROM print_jobs j JOIN printers p ON p.id = j.printer_id
         WHERE p.daemon_id = ? AND j.state = 'waiting' AND j.asked_at >= ?
           AND NOT EXISTS (SELECT 1 FROM print_jobs WHERE printer_id = j.printer_id AND state IN ('printing','unclear'))`,
        daemonId, now - FRESH_MILLISECONDS,
      );
      return (await getPrinters(tx, now, daemonId)).map((p) => ({ ...p, pending: waiting.some((j) => j.printer_id === p.id) }));
    });
    return c.json(printers);
  });
  app.post('/status', async (c) => {
    const status = await readBody(c, statusInput);
    const canPrintSmall = c.req.header(STATION_LENGTHS_HEADER)?.split(',').includes(String(SMALL_LENGTH)) ?? false;
    const job = await db.transaction(async (tx) => {
      await c.get('authenticate')(tx);
      const now = Date.now();
      const printer = await readyPrinter(tx, c.get('daemonId'), status, now);
      return printer && claim(tx, printer, now, canPrintSmall);
    });
    return c.json({ job });
  });
  app.post('/result', async (c) => {
    const { id, job, attempt, outcome, problem, claim } = await readBody(c, resultInput);
    const retired = await db.transaction(async (tx) => {
      await c.get('authenticate')(tx);
      const owned = await tx.first('SELECT 1 FROM printers WHERE id = ? AND daemon_id = ?', id, c.get('daemonId'));
      if (!owned) throw fail(404, 'Printer not found.');
      const now = Date.now();
      const saved = await tx.first(
        `UPDATE print_jobs SET state = ?1, picture = CASE WHEN ?1 = 'printed' THEN '' ELSE picture END, problem = ?2, changed_at = ?3
         WHERE id = ?4 AND attempt = ?5 AND printer_id = ?6 AND page = ?7 AND state IN ('printing', 'unclear') RETURNING id`,
        outcome === 'returned' ? 'waiting' : outcome, problem, now, job, attempt, id, claim,
      );
      if (saved) {
        await tx.run('UPDATE printers SET last_seen_at = ?, problem = ? WHERE id = ?', now, problem, id);
        if (outcome === 'printed') {
          await tx.run("UPDATE print_jobs SET asked_at = ? WHERE printer_id = ? AND state = 'waiting' AND asked_at >= ?",
            now, id, now - FRESH_MILLISECONDS);
          return labelPrinted(tx, job);
        }
      }
    });
    if (retired) await db.announce('');
    return c.json({ saved: true });
  });
  return app;
}
