import type { LookupAnswer, LookupOffer } from '../shared/lookup.js';
import { inShared, openHouseholds, requireHousehold } from './households.js';
import { LookupBackoff, type LookupSource } from './lookup-sources.js';
import type { Database, Queries } from './storage.js';

const DAY = 86_400_000;
const PROMPT_VERSION = 1;
const LEASE = 45_000;

interface Cached {
  answers: string | null;
  synthesis: string | null;
  pending_until: number;
  updated_at: number;
}

const shareable = (answers: LookupAnswer[]) => answers.filter(({ status }) => status !== 'limit');

export async function savedLookup(db: Queries, key: string, sources: LookupSource[]) {
  const row = await db.first<Cached>('SELECT * FROM product_lookups WHERE question = ?', key);
  const summary = row?.synthesis ? JSON.parse(row.synthesis) as { version: number; offers: LookupOffer[] } : null;
  const answers = row?.answers ? shareable(JSON.parse(row.answers) as LookupAnswer[]) : null;
  const offers = summary?.version === PROMPT_VERSION ? summary.offers : null;
  const missing = sources.some((source) => !answers?.some(({ name }) => name === source.name));
  const retry = missing || (answers?.some(({ status }) => status === 'offline') &&
    !answers.some(({ status }) => status === 'found') && (row?.updated_at ?? 0) < Date.now() - 60_000);
  return { answers, offers, retry, busy: (row?.pending_until ?? 0) > Date.now() };
}

export async function reserveLookup(db: Database, key: string, sources: LookupSource[], refine: boolean) {
  return inShared(() => db.transaction(async (tx) => {
    const saved = await savedLookup(tx, key, sources);
    if (saved.busy || (refine ? !saved.answers || saved.offers : saved.answers && !saved.retry)) return null;
    const now = Date.now();
    const until = now + LEASE;
    await tx.run(
      `INSERT INTO product_lookups (question, pending_until, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (question) DO UPDATE SET pending_until = excluded.pending_until`,
      key, until, now,
    );
    return { ...saved, until };
  }));
}

export async function saveLookup(db: Database, key: string, until: number, answers: LookupAnswer[], offers: LookupOffer[] | null) {
  await db.run(
    `UPDATE product_lookups SET answers = ?, synthesis = ?, updated_at = ?, pending_until = 0
     WHERE question = ? AND pending_until = ?`,
    JSON.stringify(shareable(answers)), offers && JSON.stringify({ version: PROMPT_VERSION, offers }), Date.now(), key, until,
  );
}

async function budget(db: Database, source: LookupSource) {
  const household = requireHousehold();
  return inShared(() => db.transaction(async (tx) => {
    const now = Date.now();
    const homes = await openHouseholds(tx);
    const index = homes.indexOf(household);
    if (index < 0) return false;
    const share = Math.max(1, Math.floor(source.daily / homes.length) + Number(index < source.daily % homes.length));
    await tx.run('DELETE FROM lookup_calls WHERE source = ? AND called_at <= ?', source.name, now - DAY);
    if (await tx.first('SELECT 1 FROM lookup_calls WHERE source = ? AND called_at > ?', `pause:${source.name}`, now)) return false;
    const usage = await tx.first<{ calls: number; own: number; latest: number | null }>(
      `SELECT COUNT(*) AS calls, COUNT(*) FILTER (WHERE household_id = ?) AS own, MAX(called_at) AS latest
       FROM lookup_calls WHERE source = ?`, household, source.name,
    );
    if (usage!.own >= share || usage!.calls >= source.daily || (usage!.latest !== null && now - usage!.latest < Math.max(1, source.intervalMs))) return false;
    await tx.run('INSERT INTO lookup_calls (source, called_at, household_id) VALUES (?, ?, ?)', source.name, now, household);
    return true;
  }));
}

export async function askSources(db: Database, sources: LookupSource[], previous: LookupAnswer[] | null) {
  return Promise.all(sources.map(async (source): Promise<LookupAnswer> => {
    const known = previous?.find(({ name, status }) => name === source.name && (status === 'found' || status === 'empty'));
    if (known) return known;
    if (!await budget(db, source)) return { name: source.name, status: 'limit', facts: [] };
    try {
      return await source.read(AbortSignal.timeout(4500));
    } catch (error) {
      if (error instanceof LookupBackoff) {
        await inShared(() => db.transaction(async (tx) => {
          await tx.run('DELETE FROM lookup_calls WHERE source = ? AND called_at <= ?', `pause:${source.name}`, Date.now());
          await tx.run('INSERT INTO lookup_calls (source, called_at) VALUES (?, ?) ON CONFLICT DO NOTHING', `pause:${source.name}`, error.retryAt);
        }));
        return { name: source.name, status: 'limit', facts: [] };
      }
      return { name: source.name, status: 'offline', facts: [] };
    }
  }));
}
