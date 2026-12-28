import type Anthropic from '@anthropic-ai/sdk';
import { requireHousehold } from './households.js';
import type { Queries } from './storage.js';

export function monthStart(now: number) {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

export function costOf(sonnet: boolean, usage: Anthropic.Usage) {
  const { input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens } = usage;
  const rate = sonnet ? 2_000 : 100;
  return rate * (input_tokens + output_tokens * 5 + (cache_creation_input_tokens ?? 0) * 1.25 + (cache_read_input_tokens ?? 0) / 10);
}

export async function recordCall(db: Queries, started: number, sonnet: boolean, usage: Anthropic.Usage) {
  await db.run(
    `INSERT INTO claude_calls (household_id, started_at, sonnet, pooled, reserved, nanodollars)
     VALUES (?, ?, ?, 0, 0, ?)`, requireHousehold(), started, Number(sonnet), costOf(sonnet, usage),
  );
}
