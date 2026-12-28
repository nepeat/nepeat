import type Anthropic from '@anthropic-ai/sdk';
import { fail } from './context.js';
import { FIRST, inShared, requireHousehold } from './households.js';
import type { Database } from './storage.js';

const READINGS = 500;
const SONNET_READINGS = 300;
const DOLLAR = 1_000_000_000;
const POOL = 10 * DOLLAR;
const MAX_INPUT_TOKENS = 1_000_000;
export const LONG_PROMPT = 100_000;
const STALE_AFTER = 5 * 60_000;

export function monthStart(now: number, offset = 0) {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1);
}

function exhausted(now: number, what: string) {
  const date = new Date(monthStart(now, 1)).toLocaleDateString('en-US', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  return fail(429, `${what} until ${date}; type it in or scan a barcode instead.`);
}

/** Nanodollars for a token that goes in. One that comes out costs five times as much. Haiku has a higher price for a long prompt. */
const rateOf = (sonnet: boolean, prompt: number) => sonnet ? 2_000 : prompt > LONG_PROMPT ? 500 : 100;
const priceOf = (sonnet: boolean, input: number, output: number) => rateOf(sonnet, input) * (input + output * 5);

function costOf(sonnet: boolean, usage: Anthropic.Usage) {
  const { input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens } = usage;
  const [written, read] = [cache_creation_input_tokens ?? 0, cache_read_input_tokens ?? 0];
  return Math.round(rateOf(sonnet, input_tokens + written + read) * (input_tokens + output_tokens * 5 + written * 1.25 + read / 10));
}

export async function reserveReading(db: Database, photo: boolean, tokens: number) {
  const home = requireHousehold();
  return inShared(() => db.transaction(async (tx) => {
    const now = Date.now();
    const settings = await tx.first<{ country: string; premium: number }>(
      `SELECT h.country, CASE WHEN EXISTS (
         SELECT 1 FROM members m JOIN users u ON u.id = m.user_id
         WHERE m.household_id = h.id AND m.role = 'owner' AND u.premium = 1
       ) THEN 1 ELSE 0 END AS premium FROM households h WHERE h.id = ? AND h.closed_at IS NULL`, home,
    );
    if (!settings) throw fail(403, 'This household is closed.');
    const usage = await tx.first<{ readings: number; sonnet: number; spent: number; billed: number }>(
      `SELECT COUNT(*) FILTER (WHERE household_id = ?1) AS readings,
              COUNT(*) FILTER (WHERE household_id = ?1 AND sonnet = 1) AS sonnet,
              CAST(COALESCE(SUM(COALESCE(nanodollars, reserved)) FILTER (WHERE pooled = 1), 0) AS BIGINT) AS spent,
              CAST(COALESCE(SUM(nanodollars) FILTER (WHERE pooled = 1), 0) AS BIGINT) AS billed
       FROM claude_calls WHERE started_at >= ?2 AND (nanodollars IS NOT NULL OR started_at > ?3)`,
      home, monthStart(now), now - STALE_AFTER,
    );
    if (usage!.readings >= READINGS) throw exhausted(now, 'Your household has used all 500 readings');
    const sonnet = Boolean(settings.premium && photo && usage!.sonnet < SONNET_READINGS);
    const pooled = home !== FIRST && !settings.premium;
    const maximum = priceOf(false, MAX_INPUT_TOKENS, tokens);
    const reserved = pooled ? Math.min(maximum, POOL - usage!.spent) : 0;
    const refuse = (least: number, what: string) => usage!.billed + least <= POOL
      ? fail(503, 'Claude is busy with other readings. Try again in a minute.') : exhausted(now, what);
    if (pooled && reserved < priceOf(false, 1, 1)) throw refuse(priceOf(false, 1, 1), 'The shared Claude budget is used up');
    const ticket = await tx.first<{ id: number }>(
      `INSERT INTO claude_calls (household_id, started_at, sonnet, pooled, reserved)
       VALUES (?, ?, ?, ?, ?) RETURNING id`,
      home, now, Number(sonnet), Number(pooled), reserved,
    );
    return {
      sonnet, country: settings.country, checkInput: pooled && reserved < maximum,
      outputLimit(input: number) {
        const left = Math.floor((reserved - priceOf(false, input, 0)) / (rateOf(false, input) * 5));
        if (left < 1) throw refuse(priceOf(false, input, 1), 'The shared Claude budget is too low for this reading');
        return Math.min(tokens, left);
      },
      /** Claude bills a call that nobody waits for any more, but does not say how much. */
      interrupted: (input: number) => {
        const most = priceOf(sonnet, input, tokens);
        return db.run('UPDATE claude_calls SET nanodollars = ?, reserved = 0 WHERE id = ?', pooled ? Math.min(most, reserved) : most, ticket!.id);
      },
      finish: (used: Anthropic.Usage) => db.run(
        'UPDATE claude_calls SET nanodollars = ?, reserved = 0 WHERE id = ?', costOf(sonnet, used), ticket!.id,
      ),
      cancel: () => db.run('DELETE FROM claude_calls WHERE id = ? AND nanodollars IS NULL', ticket!.id),
    };
  }));
}
