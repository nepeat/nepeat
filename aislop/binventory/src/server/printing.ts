import type { z } from 'zod';
import {
  FRESH_MILLISECONDS,
  type answerInput,
  type FromComputer,
  type JobForComputer,
  type JobState,
  type LabelPair,
  type PrintOverview,
  type sendLabelInput,
} from '../shared/printing.js';
import { change, fail, type Actor } from './context.js';
import { readReference, referenceTo } from './history.js';
import type { Database, Queries } from './storage.js';
import { getThing } from './things.js';

const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;
/** Computers report every 20 seconds. */
const READY_WITHIN = 45 * SECOND;
const GONE_AFTER = 60 * SECOND;
const KEPT_FOR = 7 * DAY;
const SHOWN_FOR = 60 * 60 * SECOND;
const SHOWN_JOBS = 500;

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
    AND i.type = 'consumable' AND i.removed_at IS NULL`;

export async function labelPairs(db: Queries): Promise<LabelPair[]> {
  const rows = await db.all<object>(
    `SELECT ${referenceTo('b', 'bin')}, ${referenceTo('i', 'item')} ${PAIRS} ORDER BY lower(i.name), i.id`,
  );
  return rows.map((row) => ({ bin: readReference(row, 'bin')!, consumable: readReference(row, 'item')! }));
}

export function sendLabel(actor: Actor, input: z.output<typeof sendLabelInput>): Promise<{ id: number }> {
  return change(actor, async ({ db, userId, now }) => {
    if (input.consumable) {
      const previous = await db.first<{ id: number }>('SELECT id FROM print_jobs WHERE request = ?', input.request);
      if (previous) return previous;
      const pair = await db.first(`SELECT 1 ${PAIRS} AND b.id = ? AND i.id = ?`, input.thing, input.consumable);
      if (!pair) throw fail(409, 'That consumable is not in this bin. Choose the label again.');
    } else await getThing(db, input.thing);
    await db.run("DELETE FROM print_jobs WHERE state IN ('printed', 'cancelled') AND changed_at < ?", now - KEPT_FOR);
    await db.run(
      `INSERT INTO print_jobs (request, thing_id, consumable_id, pole, length, picture, sent_by, created_at, asked_at, changed_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?8)
       ON CONFLICT (request) DO NOTHING`,
      input.request,
      input.thing,
      input.consumable ?? null,
      input.pole ? 1 : 0,
      input.length,
      input.picture,
      userId,
      now,
    );
    return (await db.first<{ id: number }>('SELECT id FROM print_jobs WHERE request = ?', input.request))!;
  });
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
        `UPDATE print_jobs SET state = 'cancelled', changed_at = ?
         WHERE sent_by = ? AND attempt = 1 AND state = 'waiting'
           AND request IN (${input.requests.map(() => '?').join(', ')})`,
        now,
        userId,
        ...input.requests,
      );
    }
    const { answer, jobs } = input;
    const { from, to } = ANSWERS[answer];
    for (const { id, attempt, state } of jobs) {
      await db.run(
        `UPDATE print_jobs
         SET attempt = attempt + CASE WHEN ?1 = 'waiting' THEN 1 ELSE 0 END,
             state = ?1, problem = NULL, asked_at = ?2, changed_at = ?2
         WHERE id = ?3 AND attempt = ?4 AND state IN (${from}) AND state = COALESCE(?5, state)`,
        to,
        now,
        id,
        attempt,
        state ?? (answer === 'cancel' ? 'waiting' : null),
      );
    }
  });
}

interface JobRow {
  id: number;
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

export async function readPrinting(db: Queries, now = Date.now()): Promise<PrintOverview> {
  await db.run(
    `UPDATE print_jobs
     SET state = 'unclear', problem = 'The computer went away while it was printing', changed_at = ?
     WHERE state = 'printing' AND computer IN (SELECT id FROM print_computers WHERE last_seen_at < ?)`,
    now,
    now - GONE_AFTER,
  );
  const computers = await db.all<{ name: string; problem: string | null }>(
    `SELECT c.name, c.problem, ${referenceTo('t', 'unclear')}
     FROM print_computers c
     LEFT JOIN things t ON t.id = (SELECT j.thing_id FROM print_jobs j WHERE j.state = 'unclear' AND j.computer = c.id ORDER BY j.id LIMIT 1)
     WHERE c.connection IS NOT NULL AND c.last_seen_at >= ? ORDER BY c.name`,
    now - READY_WITHIN,
  );
  const rows = await db.all<JobRow>(
    `WITH shown AS (
       SELECT id FROM print_jobs
       WHERE state IN ('waiting', 'printing', 'failed', 'unclear') OR changed_at >= ?
       ORDER BY (state = 'unclear') DESC, (state IN ('printing', 'failed')) DESC, (state = 'waiting') DESC, id DESC
       LIMIT ${SHOWN_JOBS}
     )
     SELECT j.id, j.attempt, ${referenceTo('t', 'thing')}, ${referenceTo('i', 'item')}, j.pole, j.length, j.state, j.problem, u.name AS sent_by_name,
            j.created_at, j.asked_at, c.name AS computer_name
     FROM print_jobs j
     JOIN shown ON shown.id = j.id
     JOIN things t ON t.id = j.thing_id
     LEFT JOIN things i ON i.id = j.consumable_id
     JOIN users u ON u.id = j.sent_by
     LEFT JOIN print_computers c ON c.id = j.computer
     ORDER BY j.id DESC`,
    now - SHOWN_FOR,
  );
  const full = rows.length === SHOWN_JOBS && rows.every(({ state }) => state !== 'printed' && state !== 'cancelled');
  const moreWaiting = full
    ? await db.all<Pick<JobRow, 'id' | 'attempt' | 'asked_at'>>(
        "SELECT id, attempt, asked_at FROM print_jobs WHERE state = 'waiting' AND id < ? ORDER BY id DESC",
        rows.findLast(({ state }) => state === 'waiting')?.id ?? Number.MAX_SAFE_INTEGER,
      )
    : [];
  return {
    ...(moreWaiting.length > 0 && {
      moreWaiting: moreWaiting.map(({ id, attempt, asked_at }) => ({ id, attempt, isOld: asked_at < now - FRESH_MILLISECONDS })),
    }),
    computers: computers.map((row) => {
      const unclear = readReference(row, 'unclear');
      return { name: row.name, problem: row.problem ?? (unclear && `It waits for a decision about ${unclear.code}`) };
    }),
    jobs: rows.map((row) => ({
      id: row.id,
      attempt: row.attempt,
      thing: readReference(row, 'thing')!,
      consumable: readReference(row, 'item') ?? undefined,
      ...(row.pole === 1 && { pole: true }),
      length: row.length,
      state: row.state,
      isOld: row.state === 'waiting' && row.asked_at < now - FRESH_MILLISECONDS,
      problem: row.problem,
      sentBy: row.sent_by_name,
      createdAt: row.created_at,
      computer: row.computer_name,
    })),
  };
}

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
  const isWaiting = "printer_id = 1 AND sticker_id IS NULL AND state = 'waiting' AND asked_at >= ?";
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
    const row = await db.first<Omit<JobForComputer, 'code'>>(
      `SELECT j.id AS job, j.attempt, j.length, j.picture, ${referenceTo('t', 'thing')}, ${referenceTo('i', 'item')}
       FROM print_jobs j JOIN things t ON t.id = j.thing_id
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
    const code = readReference(row, 'thing')!.code;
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
      `UPDATE print_jobs SET state = ?, problem = ?, changed_at = ?
       WHERE id = ? AND attempt = ? AND page = ? AND state IN ('printing', 'unclear')`,
      result.outcome === 'returned' ? 'waiting' : result.outcome,
      result.outcome === 'returned' ? null : result.problem,
      now,
      result.job,
      result.attempt,
      page,
    );
    return true;
  });
