import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeQuotas, codexQuotas } from '../dist/quotas.js';

test('codex reports expiring available credits in order, separately from usage windows', () => {
  const window = { usedPercent: 31, windowDurationMins: 10080, resetsAt: 1800000000 };
  const result = codexQuotas({
    rateLimits: { primary: window },
    rateLimitResetCredits: { availableCount: 2, credits: [
      { status: 'available', expiresAt: null },
      { status: 'spent', expiresAt: 1720000000 },
      { status: 'available', expiresAt: 1750000000, id: 'private-credit-id' },
    ] },
  });
  assert.equal(result.windows[0].durationMinutes, 10080);
  assert.equal(result.resetCredits.available, 2);
  assert.equal(result.resetCredits.expirations.length, 2);
  assert.match(result.resetCredits.expirations[0], /2025/);
  assert.equal(result.resetCredits.expirations[1], 'no expiry reported');
  assert.doesNotMatch(JSON.stringify(result), /private-credit-id/);
});

test('claude preserves model scopes and handles older and unavailable usage responses', () => {
  const read = rate_limits => claudeQuotas({ rate_limits_available: true, rate_limits });
  const limit = { kind: 'weekly_scoped', percent: 8, scope: { model: { display_name: 'Fable' } } };
  assert.deepEqual(read({ limits: [limit] }).windows, [
    { name: 'weekly_scoped', model: 'Fable', usedPercent: 8, resetsAt: null },
  ]);
  const older = read({ five_hour: null, seven_day: { utilization: 0, resets_at: null } });
  assert.equal(older.windows[0].usedPercent, 0);
  assert.throws(() => claudeQuotas({ rate_limits_available: false }), /unavailable/);
});
