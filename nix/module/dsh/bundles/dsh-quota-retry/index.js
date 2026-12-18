/**
 * Wait out an exhausted usage quota, then retry the failed model request.
 *
 * Volcengine Ark's coding plan answers a request past its rolling 5-hour
 * window with
 *
 *   429 You have exceeded the 5-hour usage quota. It will reset at
 *   2026-11-29 17:20:43 +0800 CST. … (type=TooManyRequests param=AccountQuotaExceeded)
 *
 * dsh files that under RATE_LIMIT, so @deepseek-ai/dsh-llm-retry burns its
 * five quick retries and the turn ends. This plugin sits first in the agent
 * loop's agent/request-error waterfall: for a configured provider whose
 * failure matches the provider's quota pattern it waits until the reset time
 * the provider names (plus slack), or a fixed fallback delay when it names
 * none, then re-runs the failed step in the same open turn. Everything else
 * goes down the chain untouched.
 *
 * Config (per provider id, as routed by dsh-llm-pi-ai):
 *
 *   providers:
 *     volcengine-ark:
 *       match: 'AccountQuotaExceeded|usage quota'  # regex (i) on the failure message
 *       fallbackDelayMs: 1800000   # no reset time in the message
 *       slackMs: 60000             # added to a parsed reset time
 *       maxDelayMs: 21600000       # a later reset (weekly/monthly quota) is not waited for
 *       maxWaits: 6                # consecutive quota waits on one step before giving up
 *
 * Each wait is a durable llm/retry event (mode "always", policyKey
 * '["quota-retry",…]'), so dsh-TUI's trajectory and token ledger show it and
 * the session log stays readable (llm/retry is a known event type; a custom
 * type would make the log unreadable to stock dsh). Esc / cancel aborts the
 * wait. The dsh-TUI footer shows the pending resume time.
 */
import { randomUUID } from "node:crypto";

export const name = "dsh-quota-retry";

const DEFAULTS = Object.freeze({
	match: "AccountQuotaExceeded|usage quota|quota exceeded|exceeded (?:your |the )?(?:current )?quota",
	fallbackDelayMs: 30 * 60_000,
	slackMs: 60_000,
	maxDelayMs: 6 * 3600_000,
	maxWaits: 6,
});
// Wall-clock polling, so a suspend (monotonic timers stop) doesn't stretch the wait.
const TICK_MS = 15_000;

/** Merge one provider's config over the defaults; null when unusable. */
export function resolveProvider(raw) {
	if (raw === false || raw === null) return null;
	const cfg = { ...DEFAULTS, ...(raw === true || typeof raw !== "object" ? {} : raw) };
	let pattern;
	try { pattern = new RegExp(cfg.match, "i"); } catch { return null; }
	return { ...cfg, pattern };
}

/**
 * The reset instant a provider names in its quota message, as epoch ms.
 * Understands "reset at 2026-11-29 17:20:43 +0800 [CST]" (Ark) and ISO 8601
 * ("resets at 2026-11-29T09:20:43Z").
 */
export function parseResetAt(message) {
	if (typeof message !== "string") return undefined;
	const m = /reset(?:s)?\s+(?:at|on)\s+(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)\s*(Z|[+-]\d{2}:?\d{2})?/i.exec(message);
	if (!m) return undefined;
	let zone = m[3] ?? "";
	if (/^[+-]\d{4}$/.test(zone)) zone = zone.slice(0, 3) + ":" + zone.slice(3);
	const at = Date.parse(m[1] + "T" + m[2] + (zone || "Z"));
	return Number.isFinite(at) ? at : undefined;
}

/**
 * How long to wait for this failure, or undefined to let it through.
 * @returns {{ delayMs: number, resetAt?: number } | undefined}
 */
export function planWait(cfg, failure, now = Date.now()) {
	const message = String(failure?.message ?? "");
	if (!cfg.pattern.test(message)) return undefined;
	const resetAt = parseResetAt(message);
	if (resetAt === undefined) return { delayMs: cfg.fallbackDelayMs };
	const delayMs = Math.max(resetAt - now, 0) + cfg.slackMs;
	if (delayMs > cfg.maxDelayMs) return undefined;
	return { delayMs, resetAt };
}

/** Resolve true after delayMs of wall-clock time, false if aborted first. */
function waitUntil(deadline, signal) {
	if (signal.aborted) return Promise.resolve(false);
	return new Promise((resolve) => {
		let timer;
		const done = (ok) => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); resolve(ok); };
		const onAbort = () => done(false);
		const tick = () => {
			const left = deadline - Date.now();
			if (left <= 0) return done(true);
			timer = setTimeout(tick, Math.min(left, TICK_MS));
		};
		signal.addEventListener("abort", onAbort, { once: true });
		tick();
	});
}

const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function apply(ctx, config = {}) {
	const providers = new Map();
	for (const [id, raw] of Object.entries(config?.providers ?? {})) {
		const cfg = resolveProvider(raw);
		if (cfg) providers.set(id, cfg);
		else ctx.logger?.warn?.("dsh-quota-retry: ignoring provider %s (bad config)", id);
	}
	if (providers.size === 0) return;

	const lifetime = new AbortController();
	// consecutive waits per agent step: "<session>:<turn>:<step>" → { n, retryId };
	// one live entry per session at most
	const chains = new Map();
	const waiting = new Map(); // wait id → resume time, for the footer
	const tui = ctx.get?.("tuiStatus", false);
	let disposeField;
	const showFooter = () => {
		if (!tui || typeof tui.setField !== "function") return;
		try {
			const soonest = Math.min(...waiting.values());
			const text = waiting.size === 0 ? "" : "⏸ quota → " + clock(soonest) + (waiting.size > 1 ? " ×" + waiting.size : "");
			const dispose = tui.setField("quota-retry", text, { slot: "right-tail", tone: "warning", detail: "dsh-quota-retry: provider quota exhausted; the turn resumes on its own (Esc cancels)" });
			if (typeof dispose === "function") disposeField = dispose;
		} catch { /* host refused it */ }
	};

	const recover = async (payload, next) => {
		const { agent, turn, step, provider, failure, signal } = payload;
		const cfg = providers.get(provider);
		if (!cfg || signal?.aborted || lifetime.signal.aborted) return next();
		const plan = planWait(cfg, failure);
		if (!plan) {
			if (cfg.pattern.test(String(failure?.message ?? ""))) {
				ctx.logger?.info?.("dsh-quota-retry: %s quota resets beyond maxDelayMs; not waiting", provider);
			}
			return next();
		}
		const session = String(agent?.session?.id ?? "?");
		const key = session + ":" + turn + ":" + step;
		// a different step on this session means the old one got through
		for (const k of chains.keys()) if (k !== key && k.startsWith(session + ":")) chains.delete(k);
		const chain = chains.get(key) ?? { n: 0, retryId: randomUUID() };
		if (chain.n >= cfg.maxWaits) {
			chains.delete(key);
			return next();
		}
		chain.n += 1;
		chains.set(key, chain);

		const deadline = Date.now() + plan.delayMs;
		try {
			agent.session.append("llm/retry", {
				retryId: chain.retryId, turn, step, provider,
				mode: "always",
				policyKey: JSON.stringify(["quota-retry", cfg.match, cfg.fallbackDelayMs, cfg.slackMs, cfg.maxDelayMs]),
				retry: chain.n,
				delayMs: Math.round(plan.delayMs),
				failure,
			});
		} catch (err) {
			ctx.logger?.warn?.("dsh-quota-retry: could not record the wait: %o", err);
		}
		ctx.logger?.info?.("dsh-quota-retry: %s quota exhausted; retrying at %s", provider, new Date(deadline).toISOString());

		const id = randomUUID();
		waiting.set(id, deadline);
		showFooter();
		let ok;
		try {
			ok = await waitUntil(deadline, signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal);
		} finally {
			waiting.delete(id);
			showFooter();
		}
		if (!ok) { chains.delete(key); return undefined; }
		try { agent.session.append("llm/retry-started", { retryId: chain.retryId, turn, step, retry: chain.n }); } catch { /* best effort */ }
		return { kind: "retry" };
	};

	// prepend: ahead of dsh-llm-retry, whose quick backoff can't outlast a quota window
	const dispose = ctx.on("agent/request-error", (payload, next) => recover(payload, next), true);
	ctx.effect(() => () => {
		dispose?.();
		lifetime.abort(new Error("dsh-quota-retry disposed"));
		try { disposeField?.(); } catch { /* gone */ }
	}, "dsh-quota-retry: abort pending quota waits");
}
