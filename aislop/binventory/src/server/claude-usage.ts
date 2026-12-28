import type Anthropic from '@anthropic-ai/sdk';
import { fail } from './context.js';
import { FIRST, inShared, requireHousehold } from './households.js';
import type { Database } from './storage.js';

const READINGS = 500;
const SONNET_READINGS = 300;
const DOLLAR = 1_000_000_000;
const POOL = 10 * DOLLAR;
const HAIKU_INPUT = 100;
const HAIKU_OUTPUT = 500;
const MAX_INPUT_TOKENS = 1_000_000;
const STALE_AFTER = 5 * 60_000;

export function monthStart(now: number, offset = 0) {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1);
}

function exhausted(now: number, what: string) {
  const date = new Date(monthStart(now, 1)).toLocaleDateString('en-US', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  return fail(429, `${what} until ${date}; type it in or scan a barcode instead.`);
}

function costOf(sonnet: boolean, usage: Anthropic.Usage) {
  const { input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens } = usage;
  const rate = sonnet ? 2_000 : HAIKU_INPUT;
  return Math.round(rate * (input_tokens + output_tokens * 5 + (cache_creation_input_tokens ?? 0) * 1.25 + (cache_read_input_tokens ?? 0) / 10));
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
    const usage = await tx.first<{ readings: number; sonnet: number; spent: number }>(
      `SELECT COUNT(*) FILTER (WHERE household_id = ?1) AS readings,
              COUNT(*) FILTER (WHERE household_id = ?1 AND sonnet = 1) AS sonnet,
              CAST(COALESCE(SUM(COALESCE(nanodollars, reserved)) FILTER (WHERE pooled = 1), 0) AS BIGINT) AS spent
       FROM claude_calls WHERE started_at >= ?2 AND (nanodollars IS NOT NULL OR started_at > ?3)`,
      home, monthStart(now), now - STALE_AFTER,
    );
    if (usage!.readings >= READINGS) throw exhausted(now, 'Your household has used all 500 readings');
    const sonnet = Boolean(settings.premium && photo && usage!.sonnet < SONNET_READINGS);
    const pooled = home !== FIRST && !settings.premium;
    const maximum = MAX_INPUT_TOKENS * HAIKU_INPUT + tokens * HAIKU_OUTPUT;
    const reserved = pooled ? Math.min(maximum, POOL - usage!.spent) : 0;
    if (pooled && reserved < HAIKU_INPUT + HAIKU_OUTPUT) throw exhausted(now, 'The shared Claude budget is used up');
    const ticket = await tx.first<{ id: number }>(
      `INSERT INTO claude_calls (household_id, started_at, sonnet, pooled, reserved)
       VALUES (?, ?, ?, ?, ?) RETURNING id`,
      home, now, Number(sonnet), Number(pooled), reserved,
    );
    return {
      sonnet, country: settings.country, checkInput: pooled && reserved < maximum,
      outputLimit(input: number) {
        const left = Math.floor((reserved - input * HAIKU_INPUT) / HAIKU_OUTPUT);
        if (left < 1) throw exhausted(now, 'The shared Claude budget is too low for this reading');
        return Math.min(tokens, left);
      },
      finish: (used: Anthropic.Usage) => db.run(
        'UPDATE claude_calls SET nanodollars = ?, reserved = 0 WHERE id = ?', costOf(sonnet, used), ticket!.id,
      ),
      cancel: () => db.run('DELETE FROM claude_calls WHERE id = ? AND nanodollars IS NULL', ticket!.id),
    };
  }));
}
