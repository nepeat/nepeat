/**
 * OpenViking in the dsh-TUI footer: the shared statusline's OV segment
 * (module/common/statusline.mjs), as dsh-TUI footer fields.
 *
 *   ov          OV ✓ / OV ⚠ slow / OV ✗ offline, server and latency on hover
 *   ov:recall   ↩ N: recall injections @openviking/dsh-memory-plugin made in
 *               the session in front of you
 *
 * Health uses ~/.openviking/ovcli.conf (or OPENVIKING_URL / OPENVIKING_API_KEY)
 * and shares the statusline's probe cache, ~/.openviking/state/server-probe.json.
 * Every failure degrades to no field; nothing here may break the TUI.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const name = "dsh-tui-ov-status";

const HOME = homedir();
const expandHome = (p) => p.replace(/^~(?=$|\/)/, HOME);
const OV_HOME = process.env.OPENVIKING_HOME?.trim() ? expandHome(process.env.OPENVIKING_HOME.trim()) : join(HOME, ".openviking");
const PROBE_FILE = join(OV_HOME, "state", "server-probe.json");
const PROBE_TTL_MS = 5000;
const PROBE_TIMEOUT_MS = 1500;
const REFRESH_MS = 30_000;
const RECALL_KIND = "plugin:openviking-memory";

function readJson(path) {
	try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

function ovConfig() {
	const cli = readJson(expandHome(process.env.OPENVIKING_CLI_CONFIG_FILE || join(OV_HOME, "ovcli.conf")));
	const url = process.env.OPENVIKING_URL || process.env.OPENVIKING_BASE_URL || cli?.url;
	if (!url) return null;
	return {
		baseUrl: String(url).replace(/\/+$/, ""),
		apiKey: process.env.OPENVIKING_API_KEY || process.env.OPENVIKING_BEARER_TOKEN || cli?.api_key || "",
	};
}

async function probe(cfg) {
	const cached = readJson(PROBE_FILE);
	if (cached && typeof cached.ts === "number" && Date.now() - cached.ts < PROBE_TTL_MS && cached.base_url === cfg.baseUrl) return cached;
	const headers = cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {};
	const t0 = Date.now();
	let healthy = false;
	let error;
	try {
		const res = await fetch(`${cfg.baseUrl}/health`, { headers, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
		healthy = res.ok;
		if (!healthy) error = `health_${res.status}`;
	} catch (err) {
		error = err?.name === "TimeoutError" || err?.name === "AbortError" ? "timeout" : (err?.message || "unreachable");
	}
	const result = { healthy, latency_ms: Date.now() - t0, base_url: cfg.baseUrl, error, ts: Date.now() };
	try {
		mkdirSync(join(OV_HOME, "state"), { recursive: true });
		writeFileSync(PROBE_FILE, JSON.stringify(result));
	} catch { /* best effort */ }
	return result;
}

/** Does this session event carry the memory plugin's recall injection? */
function isRecall(event) {
	if (!event || typeof event !== "object") return false;
	const seen = new Set();
	const walk = (value, depth) => {
		if (!value || typeof value !== "object" || depth > 4 || seen.has(value)) return false;
		seen.add(value);
		if (value.kind === RECALL_KIND) return true;
		return Object.values(value).some((v) => walk(v, depth + 1));
	};
	return walk(event.payload ?? event, 0) && JSON.stringify(event).includes("<openviking-context>");
}

export function apply(ctx) {
	ctx.inject(["tuiStatus"], (ctx) => {
		const tui = ctx.get("tuiStatus", false);
		if (!tui || typeof tui.setField !== "function") return;

	let alive = true;
	const disposers = [];
	const field = (key, text, options) => {
		try {
			const dispose = tui.setField(key, text, options);
			if (typeof dispose === "function") disposers.push(dispose);
		} catch { /* host refused it; stay quiet */ }
	};

	const refresh = async () => {
		const cfg = ovConfig();
		if (!cfg) {
			field("ov", "OV –", { slot: "right-tail", tone: "dim", detail: "no OpenViking server configured (~/.openviking/ovcli.conf)" });
			return;
		}
		let result;
		try { result = await probe(cfg); } catch { return; }
		if (!alive) return;
		const where = `${cfg.baseUrl} · ${result.latency_ms} ms`;
		if (result.healthy) field("ov", "OV ✓", { slot: "right-tail", tone: "success", detail: where });
		else if (result.error === "timeout") field("ov", "OV ⚠ slow", { slot: "right-tail", tone: "warning", detail: `${where} · timed out` });
		else field("ov", "OV ✗ offline", { slot: "right-tail", tone: "error", detail: `${cfg.baseUrl} · ${result.error ?? "unreachable"}` });
	};

	const recalls = new Map();
	let current = null;
	const showRecall = () => {
		const n = current ? recalls.get(current) ?? 0 : 0;
		field("ov:recall", n > 0 ? `↩ ${n}` : "", { slot: "right-tail", tone: "dim", detail: `OpenViking recall injected ${n} time${n === 1 ? "" : "s"} this session` });
	};

	ctx.on("session/event", (session, event) => {
		try {
			current = session;
			if (isRecall(event)) {
				recalls.set(session, (recalls.get(session) ?? 0) + 1);
				showRecall();
			}
		} catch { /* never throw into the host */ }
	});
	ctx.on("session/disposed", (session) => {
		recalls.delete(session);
		if (current === session) { current = null; showRecall(); }
	});

	void refresh();
	const timer = setInterval(() => { void refresh(); }, REFRESH_MS);
	ctx.effect(() => () => {
		alive = false;
		clearInterval(timer);
		for (const dispose of disposers.splice(0)) { try { dispose(); } catch { /* gone */ } }
	}, "dsh-tui-ov-status footer fields");
	});
}
