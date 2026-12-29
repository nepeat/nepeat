import type { z } from 'zod';
import { BROWSER_PRINTER, pictureBytes, printerCode, STICKER_CODE, type PrinterTarget } from '../shared/printers.js';
import { zebraBytes } from '../shared/zpl.js';
import {
  FRESH_MILLISECONDS,
  SILENT_TAB,
  type answerInput,
  type FromComputer,
  type JobForComputer,
  type JobState,
  type ItemLabel,
  type LabelPair,
  type PrintOverview,
  type sendLabelInput,
} from '../shared/printing.js';
import { change, fail, type Actor } from './context.js';
import { readReference, referenceTo } from './history.js';
import { requireHousehold } from './households.js';
import { getPrinter, printerSettings } from './printers.js';
import type { Database, Queries } from './storage.js';
import { getThing } from './things.js';
import { hasSome } from './used-up.js';

const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;
/** Computers report every 20 seconds. */
const READY_WITHIN = 45 * SECOND;
const GONE_AFTER = 60 * SECOND;
export const PRINT_HISTORY = 7 * DAY;
const SHOWN_FOR = 60 * 60 * SECOND;
const SHOWN_JOBS = 500;
const MAX_WAITING = 500;

type Hello = Extract<FromComputer, { type: 'hello' }>;
type Result = Extract<FromComputer, { type: 'result' }>;

/** One WebSocket of one page. Only the newest one of a computer counts. */
export interface Connection {
  id: string;
  computer: string;
  page: string;
}

const attemptKey = (job: number, attempt: number) => `${job}/${attempt}`;

const PAIRS = `FROM things b JOIN things i ON i.parent_id = b.id
  WHERE b.type = 'bin' AND b.tier IS NULL AND b.removed_at IS NULL
    AND i.type = 'consumable' AND i.removed_at IS NULL AND ${hasSome('i')}`;

export async function labelPairs(db: Queries): Promise<LabelPair[]> {
  const rows = await db.all<object>(
    `SELECT ${referenceTo('b', 'bin')}, ${referenceTo('i', 'item')} ${PAIRS} ORDER BY lower(i.name), i.id`,
  );
  return rows.map((row) => ({ bin: readReference(row, 'bin')!, consumable: readReference(row, 'item')! }));
}

export async function defaultItemLabel(db: Queries) {
  const row = await db.first<{ item_label: ItemLabel }>('SELECT item_label FROM households WHERE id = ?', requireHousehold());
  return row!.item_label;
}

export async function setItemLabel(db: Queries, value: ItemLabel) {
  await db.run('UPDATE households SET item_label = ? WHERE id = ?', value, requireHousehold());
}

export function sendLabel(actor: Actor, input: z.output<typeof sendLabelInput>): Promise<{ id: number }> {
  return change(actor, async ({ db, userId, now }) => {
    const previous = await db.first<{ id: number; sent_by: number }>('SELECT id, sent_by FROM print_jobs WHERE request = ?', input.request);
    if (previous) {
      if (previous.sent_by !== userId) throw fail(409, 'This label request was already used.');
      return { id: previous.id };
    }
    if (await db.first("SELECT 1 FROM print_jobs WHERE state = 'waiting' LIMIT 1 OFFSET ?", MAX_WAITING - 1)) {
      throw fail(409, `At least ${MAX_WAITING} labels are waiting. Print or cancel some under Sent labels, then try again.`);
    }
    const printer = await getPrinter(db, input.printerId ?? BROWSER_PRINTER);
    checkPicture(printer, input.length, input.picture);
    const sticker = STICKER_CODE.test(input.thing) ? Number(input.thing.slice(4)) : null;
    if (sticker) {
      const source = await getPrinter(db, sticker);
      if (input.stickerCode !== undefined && input.stickerCode !== printerCode(source)) {
        throw fail(409, 'The printer address changed. Check the sticker and try again.');
      }
    } else if (input.consumable) {
      const pair = await db.first(`SELECT 1 ${PAIRS} AND b.id = ? AND i.id = ?`, input.thing, input.consumable);
      if (!pair) throw fail(409, 'That consumable is not in this bin. Choose the label again.');
    } else await getThing(db, input.thing);
    await db.run("DELETE FROM print_jobs WHERE state IN ('printed', 'cancelled') AND changed_at < ?", now - PRINT_HISTORY);
    await db.run(
      `INSERT INTO print_jobs (request, thing_id, consumable_id, pole, length, picture, sent_by, created_at, asked_at, changed_at, printer_id, sticker_id, label_serial)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?8, ?9, ?10, ?11)`,
      input.request,
      sticker ? null : input.thing,
      input.consumable ?? null,
      input.pole ? 1 : 0,
      input.length,
      input.picture,
      userId,
      now,
      printer.id,
      sticker,
      input.labelSerial ?? null,
    );
    if (!actor.assistant) await remember(db, userId, printer.id);
    return (await db.first<{ id: number }>('SELECT id FROM print_jobs WHERE request = ?', input.request))!;
  });
}

const remember = (db: Queries, userId: number, printerId: number) =>
  requireHousehold() === 1
    ? db.run('UPDATE users SET last_printer_id = ?1 WHERE id = ?2 AND COALESCE(last_printer_id, 1) <> ?1', printerId, userId)
    : db.run('UPDATE members SET printer_id = ?1 WHERE user_id = ?2 AND household_id = ?3 AND COALESCE(printer_id, 1) <> ?1', printerId, userId, requireHousehold());

function checkPicture(printer: PrinterTarget, length: number, picture: string) {
  const zebra = printer.kind === 'zebra';
  const bytes = zebra ? zebraBytes(printer.dpi) : pictureBytes(length);
  if (zebra !== (length === 25) || Buffer.byteLength(picture, 'base64') !== bytes) {
    throw fail(400, 'The label does not fit this printer. Check the size and resolution.');
  }
}

const ANSWERS = {
  print: { from: "'waiting', 'failed', 'unclear'", to: 'waiting' },
  cancel: { from: "'waiting', 'failed', 'unclear'", to: 'cancelled' },
  printed: { from: "'unclear'", to: 'printed' },
} as const;

/** Leaves out jobs that changed since the person saw them. */
export function answerJobs(actor: Actor, input: z.output<typeof answerInput>): Promise<void> {
  return change(actor, async ({ db, now, userId }) => {
    if (input.answer === 'stop') {
      return db.run(
        `UPDATE print_jobs SET state = 'cancelled', picture = '', changed_at = ?
         WHERE sent_by = ? AND attempt = 1 AND state = 'waiting'
           AND request IN (${input.requests.map(() => '?').join(', ')})`,
        now,
        userId,
        ...input.requests,
      );
    }
    const { answer, jobs } = input;
    if (input.printerId !== undefined) {
      if (answer !== 'print' || jobs.length !== 1) throw fail(400, 'Move one label at a time.');
      const { id, state, attempt } = jobs[0]!;
      const job = await db.first<{ length: number; picture: string; pole: number; consumable_id: string | null }>(
        `SELECT length, picture, pole, consumable_id FROM print_jobs
         WHERE id = ? AND attempt = ? AND state = ? AND state IN ('waiting', 'failed', 'unclear')`,
        id, attempt, state ?? null,
      );
      if (!job) throw fail(409, 'This job changed. Check the queue before trying again.');
      const printer = await getPrinter(db, input.printerId);
      const length = input.length ?? job.length;
      if ((job.pole || job.consumable_id) && (length !== job.length || input.picture !== undefined)) {
        throw fail(400, 'Keep this label on tape of the same length.');
      }
      const picture = input.picture ?? job.picture;
      checkPicture(printer, length, picture);
      await db.run(
        `UPDATE print_jobs SET printer_id = ?, length = ?, picture = ?, attempt = attempt + 1, state = 'waiting',
         problem = NULL, page = NULL, computer = NULL, asked_at = ?, changed_at = ? WHERE id = ?`,
        printer.id, length, picture, now, now, id,
      );
      return remember(db, userId, printer.id);
    }
    const { from, to } = ANSWERS[answer];
    let lastPrinter: number | undefined;
    for (const { id, attempt, state } of jobs) {
      const changed = await db.first<{ printer_id: number }>(
        `UPDATE print_jobs
         SET attempt = attempt + CASE WHEN ?1 = 'waiting' THEN 1 ELSE 0 END,
             state = ?1, picture = CASE WHEN ?1 = 'waiting' THEN picture ELSE '' END,
             problem = NULL, asked_at = ?2, changed_at = ?2
         WHERE id = ?3 AND attempt = ?4 AND state IN (${from}) AND state = COALESCE(?5, state)
         RETURNING printer_id`,
        to,
        now,
        id,
        attempt,
        state ?? (answer === 'cancel' ? 'waiting' : null),
      );
      if (changed && answer === 'print') lastPrinter = changed.printer_id;
    }
    if (lastPrinter) await remember(db, userId, lastPrinter);
  });
}

interface JobRow {
  id: number;
  label_serial: string | null;
  printer_id: number;
  sticker_id: number | null;
  sticker_name: string | null;
  pole: number;
  attempt: number;
  length: number;
  state: JobState;
  problem: string | null;
  sent_by_name: string;
  created_at: number;
  asked_at: number;
  computer_name: string | null;
}

export const recentPrintJobs = (db: Queries, now: number, limit = SHOWN_JOBS) => db.all<JobRow & { total: number }>(
    `WITH shown AS (
       SELECT id, COUNT(*) OVER () AS total FROM print_jobs
       WHERE state IN ('waiting', 'printing', 'failed', 'unclear') OR changed_at >= ?
       ORDER BY (state = 'unclear') DESC, (state IN ('printing', 'failed')) DESC, (state = 'waiting') DESC, id DESC
       LIMIT ?
     )
     SELECT j.id, j.printer_id, j.sticker_id, s.name AS sticker_name, j.attempt, ${referenceTo('t', 'thing')}, ${referenceTo('i', 'item')}, j.pole, j.length, j.state, j.problem, u.name AS sent_by_name,
            j.created_at, j.asked_at, j.label_serial, c.name AS computer_name, shown.total
     FROM print_jobs j
     JOIN shown ON shown.id = j.id
     LEFT JOIN things t ON t.id = j.thing_id
     LEFT JOIN printers s ON s.id = j.sticker_id
     LEFT JOIN things i ON i.id = j.consumable_id
     JOIN users u ON u.id = j.sent_by
     LEFT JOIN print_computers c ON c.id = j.computer
     ORDER BY j.id DESC`,
    now - SHOWN_FOR, limit,
  );

export async function readPrinting(db: Queries, userId: number, limit = SHOWN_JOBS): Promise<PrintOverview> {
  const now = Date.now();
  await expireClaims(db, now);
  await db.run(
    `UPDATE print_jobs
     SET state = 'unclear', problem = 'The computer went away while it was printing', changed_at = ?
     WHERE state = 'printing' AND computer IN (SELECT id FROM print_computers WHERE last_seen_at < ?)`,
    now,
    now - GONE_AFTER,
  );
  const computers = await db.all<{ name: string; problem: string | null; last_seen_at: number }>(
    `SELECT c.name, c.problem, c.last_seen_at, ${referenceTo('t', 'unclear')}
     FROM print_computers c
     LEFT JOIN things t ON t.id = (SELECT j.thing_id FROM print_jobs j WHERE j.state = 'unclear' AND j.computer = c.id ORDER BY j.id LIMIT 1)
     WHERE c.connection IS NOT NULL AND c.last_seen_at >= ? ORDER BY c.name`,
    now - GONE_AFTER,
  );
  const rows = await recentPrintJobs(db, now, limit);
  const full = rows.length === limit && rows.every(({ state }) => state !== 'printed' && state !== 'cancelled');
  const moreWaiting = full
    ? await db.all<Pick<JobRow, 'id' | 'attempt' | 'asked_at'>>(
        "SELECT id, attempt, asked_at FROM print_jobs WHERE state = 'waiting' AND id < ? ORDER BY id DESC",
        rows.findLast(({ state }) => state === 'waiting')?.id ?? Number.MAX_SAFE_INTEGER,
      )
    : [];
  const decisionAbout = (row: object, key: string) => {
    const label = readReference(row, key);
    return label && `It waits for a decision about ${label.code}`;
  };
  const ready = computers.filter((row) => row.last_seen_at >= now - READY_WITHIN)
    .map((row) => ({ name: row.name, problem: row.problem ?? decisionAbout(row, 'unclear') }));
  const settings = await printerSettings(db, userId, now);
  for (const printer of settings.printers) {
    if (printer.id === BROWSER_PRINTER) {
      printer.online = ready.length > 0;
      printer.problem = ready.some(({ problem }) => !problem) ? null
        : ready[0]?.problem ?? (computers.length ? SILENT_TAB : 'No computer is ready to print');
    } else {
      const unclear = rows.findLast(({ state, printer_id }) => state === 'unclear' && printer_id === printer.id);
      if (unclear) printer.problem ??= decisionAbout(unclear, 'thing') ?? 'It waits for a decision about a printer sticker';
    }
  }
  return {
    ...settings,
    defaultItemLabel: await defaultItemLabel(db),
    ...(moreWaiting.length > 0 && {
      moreWaiting: moreWaiting.map(({ id, attempt, asked_at }) => ({ id, attempt, isOld: asked_at < now - FRESH_MILLISECONDS })),
    }),
    computers: ready,
    ...(rows[0] && rows[0].total > rows.length && { jobTotal: rows[0].total }),
    jobs: rows.map((row) => ({
      id: row.id,
      ...(row.label_serial && { labelSerial: row.label_serial }),
      attempt: row.attempt,
      printerId: row.printer_id,
      ...(row.sticker_id && { stickerId: row.sticker_id }),
      thing: readReference(row, 'thing') ?? { id: `prn-${row.sticker_id}`, code: `prn-${row.sticker_id}`, name: row.sticker_name! },
      consumable: readReference(row, 'item') ?? undefined,
      ...(row.pole === 1 && { pole: true }),
      length: row.length,
      state: row.state,
      isOld: row.state === 'waiting' && row.asked_at < now - FRESH_MILLISECONDS,
      problem: row.problem,
      sentBy: row.sent_by_name,
      createdAt: row.created_at,
      computer: row.computer_name ?? settings.printers.find((p) => p.id === row.printer_id)?.name ?? null,
    })),
  };
}

export const expireClaims = (db: Queries, now: number) => db.run(
  `UPDATE print_jobs SET state = 'unclear', problem = 'The daemon did not confirm this label', changed_at = ?
   WHERE state = 'printing' AND printer_id <> 1 AND changed_at < ?`,
  now, now - 2 * GONE_AFTER,
);

/** Takes over from an older connection of the same computer and settles what that one left behind. */
export function welcome(db: Database, id: string, hello: Hello, now = Date.now()): Promise<Connection> {
  const { computer, page } = hello;
  return db.transaction(async (db) => {
    await db.run(
      `INSERT INTO print_computers (id, name, connection, problem, last_seen_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE
       SET name = excluded.name, connection = excluded.connection, problem = excluded.problem,
           last_seen_at = excluded.last_seen_at`,
      computer,
      hello.name,
      id,
      hello.problem,
      now,
    );
    const held = new Set(hello.holding.map(({ job, attempt }) => attemptKey(job, attempt)));
    const jobs = await db.all<{ id: number; attempt: number; page: string }>(
      "SELECT id, attempt, page FROM print_jobs WHERE state = 'printing' AND computer = ?",
      computer,
    );
    for (const job of jobs) {
      if (job.page !== page) {
        await db.run(
          "UPDATE print_jobs SET state = 'unclear', problem = ?, changed_at = ? WHERE id = ?",
          'The page was closed or reloaded while it was printing',
          now,
          job.id,
        );
      } else if (!held.has(attemptKey(job.id, job.attempt))) {
        await db.run("UPDATE print_jobs SET state = 'waiting', changed_at = ? WHERE id = ?", now, job.id);
      }
    }
    return { id, computer, page };
  });
}

/** False when a newer connection has taken over, or the person has signed out. */
export async function reportStatus(
  db: Queries,
  { id, computer }: Connection,
  problem: string | null,
  now = Date.now(),
): Promise<boolean> {
  const row = await db.first(
    'UPDATE print_computers SET problem = ?, last_seen_at = ? WHERE id = ? AND connection = ? RETURNING id',
    problem,
    now,
    computer,
    id,
  );
  return row !== undefined;
}

export const goodbye = (db: Queries, { id, computer }: Connection) =>
  db.run('UPDATE print_computers SET connection = NULL WHERE id = ? AND connection = ?', computer, id);

/** Gives the next job to this computer and to no other. After an unclear job, someone has to look at the printer first. */
export async function takeJob(db: Database, { id, computer, page }: Connection, now = Date.now()) {
  const oldest = now - FRESH_MILLISECONDS;
  const isWaiting = "printer_id = 1 AND state = 'waiting' AND asked_at >= ?";
  if (!(await db.first(`SELECT id FROM print_jobs WHERE ${isWaiting} LIMIT 1`, oldest))) return null;
  return db.transaction(async (db): Promise<JobForComputer | null> => {
    const isFree = await db.first(
      `SELECT id FROM print_computers
       WHERE id = ?1 AND connection = ?2 AND problem IS NULL
         AND NOT EXISTS (SELECT 1 FROM print_jobs WHERE state IN ('printing', 'unclear') AND computer = ?1)`,
      computer,
      id,
    );
    if (!isFree) return null;
    const row = await db.first<Omit<JobForComputer, 'code'> & { sticker_id: number | null }>(
      `SELECT j.id AS job, j.attempt, j.length, j.picture, j.sticker_id, ${referenceTo('t', 'thing')}, ${referenceTo('i', 'item')}
       FROM print_jobs j LEFT JOIN things t ON t.id = j.thing_id
       LEFT JOIN things i ON i.id = j.consumable_id
       WHERE j.id = (SELECT id FROM print_jobs WHERE ${isWaiting} ORDER BY id LIMIT 1)`,
      oldest,
    );
    if (!row) return null;
    const { job, attempt, length, picture } = row;
    await db.run(
      "UPDATE print_jobs SET state = 'printing', problem = NULL, computer = ?, page = ?, changed_at = ? WHERE id = ?",
      computer,
      page,
      now,
      job,
    );
    // The rest of a long batch does not get old while it is being printed.
    await db.run(`UPDATE print_jobs SET asked_at = ? WHERE ${isWaiting}`, now, oldest);
    const code = readReference(row, 'thing')?.code ?? `prn-${row.sticker_id}`;
    const item = readReference(row, 'item');
    return { job, attempt, length, picture, code: item ? `${code} + ${item.code}` : code };
  });
}

/**
 * Also settles an unclear job, as long as nobody has decided about it. False when a newer connection has taken over. The
 * page sends the result again through that one, so a late copy cannot undo what happened since.
 */
export const saveResult = (db: Database, { id, computer, page }: Connection, result: Result, now = Date.now()) =>
  db.transaction(async (db): Promise<boolean> => {
    if (!(await db.first('SELECT id FROM print_computers WHERE id = ? AND connection = ?', computer, id))) return false;
    await db.run(
      `UPDATE print_jobs SET state = ?1, picture = CASE WHEN ?1 = 'printed' THEN '' ELSE picture END, problem = ?2, changed_at = ?3
       WHERE id = ?4 AND attempt = ?5 AND page = ?6 AND printer_id = 1 AND state IN ('printing', 'unclear')`,
      result.outcome === 'returned' ? 'waiting' : result.outcome,
      result.outcome === 'returned' ? null : result.problem,
      now,
      result.job,
      result.attempt,
      page,
    );
    return true;
  });
