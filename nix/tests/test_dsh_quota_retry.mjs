// node --test nix/tests/test_dsh_quota_retry.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { apply, parseResetAt, planWait, resolveProvider } from "../module/dsh/bundles/dsh-quota-retry/index.js";

// Verbatim from an OMP session on volcengine-ark (2026-11-29).
const ARK = "429 You have exceeded the 5-hour usage quota. It will reset at 2026-11-29 17:20:43 +0800 CST. We recommend upgrading your plan for more quota, or waiting for the reset. Request id: 021795936894382851c6674979656280acb89444bc1bceea90a6d (type=TooManyRequests param=AccountQuotaExceeded)";
const RESET = Date.parse("2026-11-29T09:20:43Z");

test("parses Ark's reset time with its offset", () => {
	assert.equal(parseResetAt(ARK), RESET);
	assert.equal(parseResetAt("quota resets at 2026-11-29T09:20:43Z"), RESET);
	assert.equal(parseResetAt("no time here"), undefined);
});

test("plans a wait until the reset plus slack", () => {
	const cfg = resolveProvider({ slackMs: 60_000 });
	assert.deepEqual(planWait(cfg, { message: ARK }, RESET - 3600_000), { delayMs: 3600_000 + 60_000, resetAt: RESET });
	// already past the reset: just the slack
	assert.equal(planWait(cfg, { message: ARK }, RESET + 5000).delayMs, 60_000);
	// beyond maxDelayMs (a weekly quota): let it fail
	assert.equal(planWait(cfg, { message: ARK }, RESET - 7 * 24 * 3600_000), undefined);
	// quota wording without a time: the fallback
	assert.deepEqual(planWait(cfg, { message: "429 AccountQuotaExceeded" }), { delayMs: cfg.fallbackDelayMs });
	// plain rate limiting is not ours
	assert.equal(planWait(cfg, { message: "429 Too Many Requests: rate limit, slow down" }), undefined);
});

function harness(config) {
	const listeners = {};
	const effects = [];
	const fields = [];
	const ctx = {
		on: (name, fn, prepend) => { (listeners[name] ??= []).push({ fn, prepend }); return () => {}; },
		effect: (fn) => effects.push(fn()),
		get: (n) => (n === "tuiStatus" ? { setField: (k, t) => fields.push(t) } : undefined),
		logger: { info() {}, warn() {} },
	};
	apply(ctx, config);
	return { listeners, effects, fields };
}

function payload(provider, message, signal = new AbortController().signal, events = [], step = 3) {
	return {
		agent: { session: { id: "s1", append: (type, data) => events.push({ type, data }) } },
		turn: 2, step, provider, failure: { message, code: "RATE_LIMIT", status: 429 }, retryPolicy: undefined, signal,
	};
}

test("no providers: no listener", () => {
	assert.deepEqual(harness({ providers: {} }).listeners, {});
});

test("waits for a configured provider's quota, records it, retries", async () => {
	const { listeners, fields } = harness({ providers: { "volcengine-ark": { fallbackDelayMs: 30 } } });
	const [{ fn, prepend }] = listeners["agent/request-error"];
	assert.equal(prepend, true);
	const events = [];
	let delegated = false;
	const t0 = Date.now();
	const action = await fn(payload("volcengine-ark", "429 AccountQuotaExceeded", undefined, events), async () => { delegated = true; });
	assert.deepEqual(action, { kind: "retry" });
	assert.equal(delegated, false);
	assert.ok(Date.now() - t0 >= 25);
	assert.deepEqual(events.map((e) => e.type), ["llm/retry", "llm/retry-started"]);
	assert.equal(events[0].data.mode, "always");
	assert.equal(events[0].data.provider, "volcengine-ark");
	assert.equal(events[0].data.retry, 1);
	assert.match(fields[0], /quota/);
	assert.equal(fields.at(-1), "");
});

test("other providers and other failures go down the chain", async () => {
	const { listeners } = harness({ providers: { "volcengine-ark": {} } });
	const [{ fn }] = listeners["agent/request-error"];
	const next = async () => "next";
	assert.equal(await fn(payload("opencode-go", ARK), next), "next");
	assert.equal(await fn(payload("volcengine-ark", "500 internal error"), next), "next");
});

test("cancel aborts the wait without retrying", async () => {
	const { listeners } = harness({ providers: { "volcengine-ark": { fallbackDelayMs: 60_000 } } });
	const [{ fn }] = listeners["agent/request-error"];
	const ac = new AbortController();
	const pending = fn(payload("volcengine-ark", "AccountQuotaExceeded", ac.signal), async () => "next");
	setTimeout(() => ac.abort(), 20);
	assert.equal(await pending, undefined);
});

test("gives up after maxWaits on one step, counts afresh on the next", async () => {
	const { listeners } = harness({ providers: { "volcengine-ark": { fallbackDelayMs: 1, maxWaits: 2 } } });
	const [{ fn }] = listeners["agent/request-error"];
	const next = async () => "next";
	assert.deepEqual(await fn(payload("volcengine-ark", "AccountQuotaExceeded"), next), { kind: "retry" });
	assert.deepEqual(await fn(payload("volcengine-ark", "AccountQuotaExceeded"), next), { kind: "retry" });
	assert.equal(await fn(payload("volcengine-ark", "AccountQuotaExceeded"), next), "next");
	assert.deepEqual(await fn(payload("volcengine-ark", "AccountQuotaExceeded", undefined, [], 4), next), { kind: "retry" });
});
