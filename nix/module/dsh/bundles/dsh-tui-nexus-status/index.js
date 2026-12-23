/**
 * Fireworks Nexus and OpenCode Go quota in the dsh-TUI footer.
 *
 *   quota     remaining usage and reset countdowns for the active provider
 *   model     the selected model, or the model Nexus Auto actually served
 *
 * Keys resolve from the environment, the agent-vault rendered key, or
 * agent-provider-key. Every failure degrades to no field; nothing here may
 * break the TUI.
 */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

export const name = "dsh-tui-nexus-status";

const HOME = homedir();
const expandHome = (p) => p.replace(/^~(?=$|\/)/, HOME);
const DSH_HOME = process.env.DSH_HOME?.trim() ? expandHome(process.env.DSH_HOME.trim()) : join(HOME, ".dsh");
const STATE_FILE = join(DSH_HOME, "state", "nexus-status.json");
const KEY_DIR = join(HOME, ".local", "state", "agent-vault", "keys");
const OPENCODE_GO_USAGE_URL = "https://opencode.ai/inference/go/v1/usage";
const USAGE_TTL_MS = 60_000;
const RETRY_MS = 30_000;
const TICK_MS = 15_000;
const REQUEST_TIMEOUT_MS = 4_000;
const MODEL_SWITCH_RECORD = "plugin:dsh-tui-nexus-status/model-switch";
const execFileAsync = promisify(execFile);

async function resolveAppendPluginRecord() {
	const anchors = new Set();
	const addAnchor = (value) => {
		if (typeof value !== "string" || !value) return;
		anchors.add(value);
		try {
			if (!value.startsWith("file:")) anchors.add(realpathSync(value));
		} catch { /* path may be a URL or already gone */ }
	};
	addAnchor(import.meta.url);
	addAnchor(process.argv[1]);
	for (const anchor of anchors) {
		try {
			const require = createRequire(anchor);
			for (const target of ["@deepseek-ai/dsh-session-store", "@deepseek-ai/dsh-session"]) {
				try {
					const resolved = require.resolve(target);
					const mod = await import(pathToFileURL(resolved).href);
					if (typeof mod?.appendPluginRecord === "function") return mod.appendPluginRecord;
				} catch { /* try next package or anchor */ }
			}
		} catch { /* unresolvable anchor */ }
	}
	return undefined;
}

const appendPluginRecord = await resolveAppendPluginRecord();

function readJson(path) {
	try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

function writeJson(path, value) {
	try {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, JSON.stringify(value));
	} catch { /* best effort */ }
}

function finiteNumber(value) {
	const n = typeof value === "number" ? value : Number(value);
	return Number.isFinite(n) ? n : null;
}

function clamp(n, min, max) {
	return Math.min(max, Math.max(min, n));
}

function gatewayBases() {
	const configured = (process.env.NEXUS_GATEWAY_URL || process.env.FIREWORKS_GATEWAY_URL || "https://api.fireworks.ai")
		.trim()
		.replace(/\/+$/, "");
	const apiBase = configured.endsWith("/v1") ? configured : `${configured}/v1`;
	return { apiBase, rootBase: apiBase.replace(/\/v1$/, "") };
}

function isNexusProvider(provider) {
	return typeof provider === "string" && /(^|[-_])(fireworks|nexus)/i.test(provider);
}

function isOpencodeGoProvider(provider) {
	return typeof provider === "string" && /(^|[-_])opencode-go([-_]|$)/i.test(provider);
}

function formatPercent(remaining) {
	if (remaining <= 0) return "0%";
	if (remaining < 10) return `${remaining.toFixed(1)}%`;
	return `${Math.round(remaining)}%`;
}

function formatCountdown(endTime, now = Date.now()) {
	const end = Date.parse(endTime);
	if (!Number.isFinite(end)) return "";
	const ms = end - now;
	if (ms <= 0) return "now";
	const totalMinutes = Math.floor(ms / 60_000);
	if (totalMinutes < 1) return "<1m";
	if (totalMinutes < 60) return `${totalMinutes}m`;
	const totalHours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	if (totalHours < 24) return minutes > 0 ? `${totalHours}h${minutes}m` : `${totalHours}h`;
	const days = Math.floor(totalHours / 24);
	const hours = totalHours % 24;
	return hours > 0 && days < 7 ? `${days}d${hours}h` : `${days}d`;
}

function formatShortCountdown(endTime, now = Date.now()) {
	const end = Date.parse(endTime);
	if (!Number.isFinite(end)) return "";
	const ms = end - now;
	if (ms <= 0) return "now";
	const totalMinutes = Math.floor(ms / 60_000);
	if (totalMinutes < 1) return "<1m";
	if (totalMinutes < 60) return `${totalMinutes}m`;
	const roundedHours = Math.round(totalMinutes / 60);
	if (roundedHours < 24) return `${roundedHours}h`;
	const days = Math.floor(roundedHours / 24);
	const hours = roundedHours % 24;
	return hours >= 12 ? `${days + 1}d` : `${days}d`;
}

function formatClock(endTime) {
	const date = new Date(endTime);
	if (Number.isNaN(date.getTime())) return "?";
	return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(date);
}

function formatDate(endTime) {
	const date = new Date(endTime);
	if (Number.isNaN(date.getTime())) return "?";
	return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
}

function truncateText(text, max) {
	if (text.length <= max) return text;
	return max > 1 ? `${text.slice(0, max - 1)}…` : text.slice(0, Math.max(0, max));
}

async function resolveKey(variables, keyFile, helper) {
	for (const variable of variables) {
		const value = process.env[variable]?.trim();
		if (value) return value;
	}
	try {
		const value = readFileSync(keyFile, "utf8").trim();
		if (value) return value;
	} catch { /* fall through to the helper */ }
	try {
		const { stdout } = await execFileAsync("agent-provider-key", [helper], { timeout: 4_000 });
		const value = String(stdout).trim();
		if (value) return value;
	} catch { /* no key available */ }
	return null;
}

async function request(url, key) {
	const response = await fetch(url, {
		headers: { Authorization: `Bearer ${key}` },
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});
	if (!response.ok) {
		const body = await response.text().catch(() => "");
		const error = new Error(`HTTP ${response.status}${body ? `: ${body.slice(0, 120)}` : ""}`);
		error.status = response.status;
		throw error;
	}
	return response;
}

async function resolveAccount(key, cached) {
	if (cached?.accountId && cached?.userId) return cached;
	const { apiBase, rootBase } = gatewayBases();
	const verify = await request(`${rootBase}/verifyApiKey`, key);
	const accountId = verify.headers.get("x-fireworks-account-id")?.trim() || "";
	const email = verify.headers.get("x-fireworks-developer-email")?.trim() || "";
	if (!accountId) throw new Error("verifyApiKey returned no account id");
	let userId = accountId;
	try {
		const response = await request(`${apiBase}/accounts/${encodeURIComponent(accountId)}/users?pageSize=200`, key);
		const data = await response.json();
		const users = Array.isArray(data?.users) ? data.users : [];
		const match = users.find((user) => email && user?.email === email) || (users.length === 1 ? users[0] : undefined);
		const suffix = typeof match?.name === "string" ? match.name.split("/").filter(Boolean).pop() : "";
		if (suffix) userId = suffix;
	} catch { /* personal accounts use the account id as the user id */ }
	return { accountId, userId, email };
}

async function fetchUsage(key, account) {
	const { apiBase } = gatewayBases();
	const url = `${apiBase}/accounts/${encodeURIComponent(account.accountId)}/users/${encodeURIComponent(account.userId)}/nexusPlanUsage`;
	const response = await request(url, key);
	const data = await response.json();
	const monthlyUsed = finiteNumber(data?.monthly?.usedPercent);
	const sessionUsed = finiteNumber(data?.rollingWindow?.usedPercent);
	if (monthlyUsed === null) throw new Error("nexusPlanUsage missing the monthly window");
	return {
		monthly: {
			usedPercent: monthlyUsed,
			startTime: data.monthly.startTime,
			endTime: data.monthly.endTime,
		},
		// null while no 5-hour window is running
		rollingWindow: sessionUsed === null ? null : {
			usedPercent: sessionUsed,
			startTime: data.rollingWindow.startTime,
			endTime: data.rollingWindow.endTime,
		},
		fetchedAt: Date.now(),
	};
}

async function fetchOpencodeUsage(key) {
	const response = await request(OPENCODE_GO_USAGE_URL, key);
	const data = await response.json();
	const usage = data?.usage;
	const windows = {};
	for (const name of ["rolling", "weekly", "monthly"]) {
		const window = usage?.[name];
		const percent = finiteNumber(window?.percent);
		if (!window || percent === null) throw new Error(`OpenCode Go usage missing ${name} window`);
		windows[name] = {
			status: typeof window.status === "string" ? window.status : "ok",
			percent: clamp(percent, 0, 100),
			resetsAt: window.resetsAt,
		};
	}
	return { ...windows, fetchedAt: Date.now() };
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

	const stored = readJson(STATE_FILE) ?? {};
	let account = stored.account && typeof stored.account === "object" ? stored.account : null;
	let usage = stored.usage && typeof stored.usage === "object" ? stored.usage : null;
	let opencodeUsage = stored.opencodeUsage && typeof stored.opencodeUsage === "object" ? stored.opencodeUsage : null;
	let lastError = "";
	let lastAttemptAt = 0;
	let refreshing = false;
	let lastOpencodeError = "";
	let lastOpencodeAttemptAt = 0;
	let refreshingOpencode = false;
	let current = null;
	const sessions = new Map();

	const sessionInfo = (session) => {
		let info = sessions.get(session);
		if (!info) {
			info = { provider: "", model: "", servedModel: "", effort: "", loggedServedModel: null };
			sessions.set(session, info);
		}
		return info;
	};
	const currentInfo = () => (current ? sessions.get(current) ?? null : null);

	const queueModelSwitchRecord = (session, event, data, info, previous) => {
		if (typeof appendPluginRecord !== "function") return;
		if (!Number.isFinite(event?.seq) || !Number.isFinite(data?.turn) || !Number.isFinite(data?.step)) return;
		const provider = typeof info.provider === "string" ? info.provider : "";
		const requestedModel = typeof info.model === "string" ? info.model : "";
		const servedModel = typeof info.servedModel === "string" ? info.servedModel : "";
		if (!provider || !servedModel) return;
		const payload = {
			version: 1,
			assistantSeq: event.seq,
			turn: data.turn,
			step: data.step,
			provider,
			requestedModel,
			servedModel,
			previousServedModel: previous,
			switched: previous !== null && previous !== servedModel,
			...(info.effort ? { effort: info.effort } : {}),
		};
		// Plugin records are ignorable and log-only: durable for transcript
		// parsers, never part of the model-visible surface.
		queueMicrotask(() => {
			if (!alive || !sessions.has(session)) return;
			try {
				appendPluginRecord(session, MODEL_SWITCH_RECORD, payload);
			} catch { /* session closed or the append guard is still held */ }
		});
	};

	const persist = () => writeJson(STATE_FILE, { account, usage, opencodeUsage });

	const renderQuota = () => {
		const info = currentInfo();
		if (info && isOpencodeGoProvider(info.provider)) {
			if (!opencodeUsage) {
				field("quota", lastOpencodeError ? "go ⚠" : "go …", {
					slot: "right-tail",
					tone: lastOpencodeError ? "warning" : "dim",
					maxCells: 32,
					detail: lastOpencodeError ? `OpenCode Go usage unavailable: ${lastOpencodeError}` : "OpenCode Go usage loading",
				});
				return;
			}
			const now = Date.now();
			const windows = [
				["5h", opencodeUsage.rolling],
				["wk", opencodeUsage.weekly],
				["mo", opencodeUsage.monthly],
			];
			const remainingOf = (window) => {
				const used = clamp(finiteNumber(window?.percent) ?? 0, 0, 100);
				return window?.status === "rate-limited" ? 0 : Math.max(0, 100 - used);
			};
			const compact = windows.map(([label, window]) => {
				const reset = formatShortCountdown(window?.resetsAt, now);
				return `${label}${formatPercent(remainingOf(window))}${reset}`;
			}).join(" · ");
			const plain = windows.map(([label, window]) => `${label}${formatPercent(remainingOf(window))}`).join(" · ");
			const text = truncateText(`go ${compact.length + 3 <= 32 ? compact : plain}`, 32);
			const minRemaining = Math.min(...windows.map(([, window]) => remainingOf(window)));
			const tone = minRemaining <= 10 ? "error" : minRemaining <= 30 ? "warning" : "dim";
			const detail = [
				`OpenCode Go 5h ${formatPercent(remainingOf(opencodeUsage.rolling))} left (resets ${formatClock(opencodeUsage.rolling?.resetsAt)})`,
				`week ${formatPercent(remainingOf(opencodeUsage.weekly))} left (resets ${formatDate(opencodeUsage.weekly?.resetsAt)})`,
				`month ${formatPercent(remainingOf(opencodeUsage.monthly))} left (resets ${formatDate(opencodeUsage.monthly?.resetsAt)})`,
				lastOpencodeError ? `refresh failed: ${lastOpencodeError.slice(0, 48)}` : "",
			].filter(Boolean).join(" · ");
			field("quota", text, { slot: "right-tail", tone, maxCells: 32, detail });
			return;
		}
		if (!info || !isNexusProvider(info.provider)) {
			field("quota", "", { slot: "right-tail", tone: "dim", maxCells: 32 });
			return;
		}
		if (!usage) {
			field("quota", lastError ? "nx ⚠" : "nx …", {
				slot: "right-tail",
				tone: lastError ? "warning" : "dim",
				maxCells: 32,
				detail: lastError ? `Nexus usage unavailable: ${lastError}` : "Nexus usage loading",
			});
			return;
		}
		const now = Date.now();
		const sessionUsed = clamp(finiteNumber(usage.rollingWindow?.usedPercent) ?? 0, 0, 100);
		const monthlyUsed = clamp(finiteNumber(usage.monthly?.usedPercent) ?? 0, 0, 100);
		const sessionRemaining = Math.max(0, 100 - sessionUsed);
		const monthlyRemaining = Math.max(0, 100 - monthlyUsed);
		const sessionTime = formatCountdown(usage.rollingWindow?.endTime, now);
		const monthlyTime = formatCountdown(usage.monthly?.endTime, now);
		const session = usage.rollingWindow ? `5h ${formatPercent(sessionRemaining)}${sessionTime ? ` ${sessionTime}` : ""} · ` : "";
		const text = `nx ${session}mo ${formatPercent(monthlyRemaining)}${monthlyTime ? ` ${monthlyTime}` : ""}`;
		const minRemaining = Math.min(sessionRemaining, monthlyRemaining);
		const tone = minRemaining <= 10 ? "error" : minRemaining <= 30 ? "warning" : "dim";
		const detail = [
			usage.rollingWindow
				? `Nexus 5h ${formatPercent(sessionRemaining)} left (${sessionUsed.toFixed(1)}% used, resets ${formatClock(usage.rollingWindow.endTime)})`
				: "Nexus: no 5h window running",
			`month ${formatPercent(monthlyRemaining)} left (${monthlyUsed.toFixed(1)}% used, resets ${formatDate(usage.monthly?.endTime)})`,
			lastError ? `refresh failed: ${lastError.slice(0, 48)}` : "",
		].filter(Boolean).join(" · ");
		field("quota", text, { slot: "right-tail", tone, maxCells: 32, detail });
	};

	const renderModel = () => {
		const info = currentInfo();
		if (!info || !info.model) {
			field("model", "", { slot: "left-tail", tone: "dim", maxCells: 32 });
			return;
		}
		const requested = info.model;
		const served = info.servedModel || "";
		const effort = info.effort || "";
		const servedModel = isNexusProvider(info.provider) && served && served !== requested;
		const modelLabel = servedModel ? served : requested;
		const suffix = effort ? ` ${effort}` : "";
		const text = `${truncateText(modelLabel, 32 - suffix.length)}${suffix}`;
		const detail = [
			`model ${requested}`,
			servedModel ? `served ${served}` : "",
			effort ? `effort ${effort}` : "",
			`provider ${info.provider || "unknown"}`,
		].filter(Boolean).join(" · ");
		field("model", text, {
			slot: "left-tail",
			tone: servedModel ? "accent" : "dim",
			maxCells: 32,
			detail,
		});
	};

	const refresh = async (force = false) => {
		if (!alive || refreshing) return;
		const info = currentInfo();
		if (!info || !isNexusProvider(info.provider)) return;
		const now = Date.now();
		if (!force && usage && now - (usage.fetchedAt ?? 0) < USAGE_TTL_MS) return;
		if (!force && lastError && now - lastAttemptAt < RETRY_MS) return;
		if (!force && now - lastAttemptAt < 5_000) return;
		lastAttemptAt = now;
		refreshing = true;
		try {
			const key = await resolveKey(["FIREWORKS_NEXUS_KEY", "FIREWORKS_API_KEY"], join(KEY_DIR, "fireworks"), "fireworks");
			if (!key) throw new Error("no Fireworks API key");
			let resolved = await resolveAccount(key, account);
			let fetched;
			try {
				fetched = await fetchUsage(key, resolved);
			} catch (error) {
				if (account && (error?.status === 401 || error?.status === 403 || error?.status === 404)) {
					account = null;
					resolved = await resolveAccount(key, null);
					fetched = await fetchUsage(key, resolved);
				} else {
					throw error;
				}
			}
			if (!alive) return;
			account = resolved;
			usage = fetched;
			lastError = "";
			persist();
		} catch (error) {
			lastError = error?.message ? String(error.message) : "unavailable";
		} finally {
			refreshing = false;
			if (alive) {
				renderQuota();
				renderModel();
			}
		}
	};

	const refreshOpencode = async (force = false) => {
		if (!alive || refreshingOpencode) return;
		const info = currentInfo();
		if (!info || !isOpencodeGoProvider(info.provider)) return;
		const now = Date.now();
		if (!force && opencodeUsage && now - (opencodeUsage.fetchedAt ?? 0) < USAGE_TTL_MS) return;
		if (!force && lastOpencodeError && now - lastOpencodeAttemptAt < RETRY_MS) return;
		if (!force && now - lastOpencodeAttemptAt < 5_000) return;
		lastOpencodeAttemptAt = now;
		refreshingOpencode = true;
		try {
			const key = await resolveKey(["OPENCODE_API_KEY", "OPENCODE_GO_KEY"], join(KEY_DIR, "opencode"), "opencode");
			if (!key) throw new Error("no OpenCode Go API key");
			const fetched = await fetchOpencodeUsage(key);
			if (!alive) return;
			opencodeUsage = fetched;
			lastOpencodeError = "";
			persist();
		} catch (error) {
			lastOpencodeError = error?.message ? String(error.message) : "unavailable";
		} finally {
			refreshingOpencode = false;
			if (alive) {
				renderQuota();
				renderModel();
			}
		}
	};

	ctx.on("session/event", (session, event) => {
		try {
			if (!alive || !event || typeof event !== "object") return;
			const depth = session?.header?.delegationDepth;
			if (typeof depth === "number" && depth > 0) return;
			const previous = current;
			if (session) current = session;
			const type = event.type;
			const data = event.data ?? {};
			let changed = session !== previous;
			if (type === "request/header") {
				const config = data.header?.config;
				if (!config) return;
				const info = sessionInfo(session);
				if (typeof config.provider === "string" && config.provider) info.provider = config.provider;
				if (typeof config.model === "string" && config.model) info.model = config.model;
				info.effort = typeof config.reasoningEffort === "string" ? config.reasoningEffort : "";
				if (!isNexusProvider(info.provider)) info.servedModel = "";
				changed = true;
			} else if (type === "model/selection") {
				const info = sessionInfo(session);
				if (typeof data.provider === "string" && data.provider) info.provider = data.provider;
				if (typeof data.model === "string" && data.model) info.model = data.model;
				info.effort = typeof data.reasoningEffort === "string" ? data.reasoningEffort : "";
				info.servedModel = "";
				changed = true;
			} else if (type === "assistant/message") {
				const source = data.message?.source;
				if (!source || source.kind !== "model") return;
				const info = sessionInfo(session);
				if (typeof source.provider === "string" && source.provider) info.provider = source.provider;
				if (typeof source.model === "string" && source.model) info.model = source.model;
				const served = source.replayState?.response?.responseModel;
				if (typeof served === "string" && served) info.servedModel = served;
				if (
					typeof served === "string" && served &&
					isNexusProvider(info.provider) &&
					(typeof session?.firstLiveSeq !== "number" || event.seq >= session.firstLiveSeq) &&
					info.loggedServedModel !== served
				) {
					const previous = info.loggedServedModel;
					info.loggedServedModel = served;
					queueModelSwitchRecord(session, event, data, info, previous);
				}
				changed = true;
			}
			if (!changed) return;
			renderQuota();
			renderModel();
			const info = currentInfo();
			if (info && isNexusProvider(info.provider)) void refresh();
			else if (info && isOpencodeGoProvider(info.provider)) void refreshOpencode();
		} catch { /* never throw into the host */ }
	});
	ctx.on("session/disposed", (session) => {
		sessions.delete(session);
		if (current === session) {
			current = null;
			renderQuota();
			renderModel();
		}
	});

	void refresh();
	const timer = setInterval(() => {
		if (!alive) return;
		renderQuota();
		renderModel();
		const info = currentInfo();
		if (info && isNexusProvider(info.provider)) void refresh();
		else if (info && isOpencodeGoProvider(info.provider)) void refreshOpencode();
	}, TICK_MS);
	ctx.effect(() => () => {
		alive = false;
		clearInterval(timer);
		for (const dispose of disposers.splice(0)) {
			try { dispose(); } catch { /* gone */ }
		}
	}, "dsh-tui-nexus-status footer fields");
	});
}
