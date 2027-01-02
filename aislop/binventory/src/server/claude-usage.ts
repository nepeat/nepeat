import type Anthropic from '@anthropic-ai/sdk';
import { fail } from './context.js';
import { FIRST, inShared, requireHousehold } from './households.js';
import type { Database } from './storage.js';

/** How much each household can have read in a month. */
export const READINGS = Number(process.env['CLAUDE_READINGS']) > 0 ? Number(process.env['CLAUDE_READINGS']) : 500;
const SONNET_READINGS = 300;
export const DOLLAR = 1_000_000_000;
export const POOL = 10 * DOLLAR;
/** What each household with premium can spend in a month. The first has no limit. */
export const PREMIUM_BUDGET = 10 * DOLLAR;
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
      'SELECT country, premium FROM households WHERE id = ? AND closed_at IS NULL', home,
    );
    if (!settings) throw fail(403, 'This space is closed.');
    const pooled = home !== FIRST && !settings.premium;
    const limit = home === FIRST ? null : pooled ? POOL : PREMIUM_BUDGET;
    const budget = pooled ? 'The shared Claude budget' : 'This space’s Claude budget';
    const drawn = pooled ? 'pooled = 1' : 'household_id = ?1 AND pooled = 0';
    const usage = await tx.first<{ readings: number; sonnet: number; spent: number; billed: number }>(
      `SELECT COUNT(*) FILTER (WHERE household_id = ?1) AS readings,
              COUNT(*) FILTER (WHERE household_id = ?1 AND sonnet = 1) AS sonnet,
              CAST(COALESCE(SUM(COALESCE(nanodollars, reserved)) FILTER (WHERE ${drawn}), 0) AS BIGINT) AS spent,
              CAST(COALESCE(SUM(nanodollars) FILTER (WHERE ${drawn}), 0) AS BIGINT) AS billed
       FROM claude_calls WHERE started_at >= ?2 AND (nanodollars IS NOT NULL OR started_at > ?3)`,
      home, monthStart(now), now - STALE_AFTER,
    );
    if (usage!.readings >= READINGS) throw exhausted(now, `This space has used all ${READINGS} readings`);
    const sonnet = Boolean(settings.premium && photo && usage!.sonnet < SONNET_READINGS);
    const maximum = priceOf(sonnet, MAX_INPUT_TOKENS, tokens);
    const reserved = limit === null ? 0 : Math.min(maximum, limit - usage!.spent);
    const refuse = (least: number, what: string) => usage!.billed + least <= limit!
      ? fail(503, 'Claude is busy with other readings. Try again in a minute.') : exhausted(now, `${budget} is ${what}`);
    if (limit !== null && reserved < priceOf(sonnet, 1, 1)) throw refuse(priceOf(sonnet, 1, 1), 'used up');
    const ticket = await tx.first<{ id: number }>(
      `INSERT INTO claude_calls (household_id, started_at, sonnet, pooled, reserved)
       VALUES (?, ?, ?, ?, ?) RETURNING id`,
      home, now, Number(sonnet), Number(pooled), reserved,
    );
    return {
      sonnet, country: settings.country, checkInput: limit !== null && reserved < maximum,
      outputLimit(input: number) {
        const left = Math.floor((reserved - priceOf(sonnet, input, 0)) / (rateOf(sonnet, input) * 5));
        if (left < 1) throw refuse(priceOf(sonnet, input, 1), 'too low for this reading');
        return Math.min(tokens, left);
      },
      /** Claude bills a call that nobody waits for any more, but does not say how much. */
      interrupted: (input: number) => {
        const most = priceOf(sonnet, input, tokens);
        return db.run('UPDATE claude_calls SET nanodollars = ?, reserved = 0 WHERE id = ?', limit === null ? most : Math.min(most, reserved), ticket!.id);
      },
      finish: (used: Anthropic.Usage) => db.run(
        'UPDATE claude_calls SET nanodollars = ?, reserved = 0 WHERE id = ?', costOf(sonnet, used), ticket!.id,
      ),
      cancel: () => db.run('DELETE FROM claude_calls WHERE id = ? AND nanodollars IS NULL', ticket!.id),
    };
  }));
}
