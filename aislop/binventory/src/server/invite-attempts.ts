import { isIP } from 'node:net';
import { checkEasterEgg, cleanCode } from '../shared/invite-code.js';
import { codeHash, findInvite, problemWith } from './invites.js';
import { hash } from './sessions.js';
import type { Database, Queries } from './storage.js';

const MAX_CODES = 1_000_000;
const NEW_CODES_PER_HOUR = 100;
const MAX_PENDING = 4096;
const MAX_ADDRESSES = 16_384;
const HOUR = 60 * 60 * 1000;

type Budget = { left: number };
type Visit = { until: number; misses: number; pending: number; timer: NodeJS.Timeout; budget?: Budget };
type Attempt = { code: string; at: number; over: boolean; budget: Budget };
type Row = { id: number; code: string; attempts: number; over_limit: number; first_at: number; last_at: number };

function visitor(address: string) {
  if (isIP(address) !== 6) return hash(address);
  const ip = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const [left, right] = ip.split('::');
  const start = left ? left.split(':') : [];
  const end = right ? right.split(':') : [];
  const parts = [...start, ...Array<string>(8 - start.length - end.length).fill('0'), ...end];
  if (ip.startsWith('::ffff:')) {
    return hash(parts.slice(-2).flatMap((part) => [parseInt(part, 16) >> 8, parseInt(part, 16) & 255]).join('.'));
  }
  return hash(parts.slice(0, 4).join(':'));
}

const placeholders = (values: unknown[]) => values.map(() => '?').join(',');

async function saveBatch(db: Queries, batch: Attempt[]) {
  const hashes = [...new Set(batch.map(({ code }) => codeHash(code)))];
  const known = await db.all<{ code_hash: string }>(
    `SELECT code_hash FROM invites WHERE code_hash IN (${placeholders(hashes)})`, ...hashes,
  );
  const real = new Set(known.map(({ code_hash }) => code_hash));
  const guesses = batch.filter(({ code }) => !real.has(codeHash(code)));
  if (!guesses.length) return;
  const keys = [...new Set(guesses.map(({ code }) => code.toLowerCase()))];
  const existing = await db.all<Row>(`SELECT * FROM invalid_invite_codes WHERE lower(code) IN (${placeholders(keys)})`, ...keys);
  const rows = new Map(existing.map((row) => [row.code.toLowerCase(), row]));
  const last = await db.first<{ id: number }>('SELECT id FROM invalid_invite_codes ORDER BY id DESC LIMIT 1');
  let lastId = last?.id ?? 0;
  const oldest = lastId + keys.length - rows.size > MAX_CODES
    ? await db.all<Pick<Row, 'id' | 'code'>>(
      'SELECT id, code FROM invalid_invite_codes ORDER BY last_at, id LIMIT ?', keys.length + 1,
    )
    : [];
  const reusable = oldest.filter(({ code }) => !rows.has(code.toLowerCase()) && !checkEasterEgg(code));
  const changes = new Map<number, Row>();
  for (const { code, at, over, budget } of guesses) {
    const key = code.toLowerCase();
    let row = rows.get(key);
    if (!row) {
      if (!budget.left) continue;
      const id = lastId < MAX_CODES ? ++lastId : reusable.shift()?.id;
      if (!id) continue;
      budget.left--;
      row = { id, code, attempts: 0, over_limit: 0, first_at: at, last_at: at };
      rows.set(key, row);
    }
    row.attempts++;
    if (over) row.over_limit++;
    row.last_at = Math.max(row.last_at, at);
    changes.set(row.id, row);
  }
  if (!changes.size) return;
  const updated = [...changes.values()];
  await db.run(
    `INSERT INTO invalid_invite_codes (id, code, attempts, over_limit, first_at, last_at)
     VALUES ${updated.map(() => '(?,?,?,?,?,?)').join(',')}
     ON CONFLICT (id) DO UPDATE SET code = excluded.code, attempts = excluded.attempts,
       over_limit = excluded.over_limit, first_at = excluded.first_at, last_at = excluded.last_at`,
    ...updated.flatMap((row) => [row.id, row.code, row.attempts, row.over_limit, row.first_at, row.last_at]),
  );
}

export function inviteAttempts(db: Database) {
  const visits = new Map<string, Visit>();
  const forget = (key: string) => {
    clearTimeout(visits.get(key)?.timer);
    visits.delete(key);
  };
  const queue: Attempt[] = [];
  let writing = false;
  const flush = async () => {
    const batch = queue.splice(0, 128);
    await db.transaction((tx) => saveBatch(tx, batch)).catch(() => undefined);
    if (queue.length) schedule();
    else writing = false;
  };
  const schedule = () => setTimeout(() => void flush(), 25).unref();
  const record = (visit: Visit, code: string, over: boolean) => {
    if (!code || queue.length >= MAX_PENDING) return;
    visit.budget ??= { left: NEW_CODES_PER_HOUR };
    queue.push({ code, at: Date.now(), over, budget: visit.budget });
    if (!writing) {
      writing = true;
      schedule();
    }
  };

  return async (address: string, code: string) => {
    const key = visitor(address);
    const now = Date.now();
    const cleaned = cleanCode(code);
    let visit = visits.get(key);
    if (!visit || visit.until <= now) {
      if (visit) forget(key);
      if (visits.size >= MAX_ADDRESSES) forget(visits.keys().next().value!);
      visit = { until: now + HOUR, misses: 0, pending: 0, timer: setTimeout(() => forget(key), HOUR).unref() };
      visits.set(key, visit);
    }
    visit.pending++;
    try {
      if (visit.misses + visit.pending > 6) {
        record(visit, cleaned, true);
        return { error: 'Too many tries. Please come back later.' };
      }
      const invite = /^[a-zA-Z0-9]{9}$/.test(code) ? await findInvite(db, codeHash(code)) : undefined;
      const error = problemWith(invite);
      if (!error && invite) return { invite };
      if (!checkEasterEgg(cleaned)) visit.misses++;
      if (!invite) record(visit, cleaned, false);
      return { error };
    } finally {
      visit.pending--;
      if (!visit.pending && !visit.misses && !visit.budget && visits.get(key) === visit) forget(key);
    }
  };
}
