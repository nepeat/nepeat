#!/usr/bin/env node

/**
 * Shared Claude Code / Antigravity CLI statusline:
 * quota, path, model, context and OpenViking state.
 *
 * Installed to ~/.claude/statusline.mjs by module/claude.nix and to
 * ~/.gemini/antigravity-cli/statusline.mjs by module/antigravity.nix.
 *
 * Layout:
 *   ~/path │ Model · high · ctx 58% left │ 5h 80% · 2h13m │ wk 64% │ OV ✓ │ ↩ 3 mem …
 *
 * Empty stdout is a valid statusline, and this must never crash the host CLI.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HOME = homedir();
const STATE_MAX_AGE_MS = 30 * 60_000;
const SESSION_EVENT_MAX_AGE_MS = 60_000;
const PROBE_TTL_MS = 5000;
const PROBE_TIMEOUT_MS = 1000;
const DEFAULT_MAX_WIDTH = 160;
const ESC = "\x1b[";

const COLOR = !process.env.NO_COLOR
  && !process.env.OPENVIKING_STATUSLINE_NO_COLOR
  && process.env.TERM !== "dumb";
const c = (code, s) => (COLOR ? `${ESC}${code}m${s}${ESC}0m` : s);
const dim = (s) => c("2", s);
const green = (s) => c("32", s);
const red = (s) => c("31", s);
const yellow = (s) => c("33", s);
const cyan = (s) => c("36", s);
const blue = (s) => c("34", s);

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const clampPct = (v) => Math.min(100, Math.max(0, Math.round(v)));
const isAgy = (stdin) => stdin?.product === "antigravity" || process.argv.includes("--antigravity");

function human(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "?";
  if (n < 1000) return String(n);
  if (n < 10_000) return (n / 1000).toFixed(1) + "k";
  return Math.round(n / 1000) + "k";
}

function byRemaining(remaining, text) {
  if (remaining <= 10) return red(text);
  if (remaining <= 30) return yellow(text);
  return dim(text);
}

// ---------------------------------------------------------------- stdin

async function readStdin() {
  if (process.stdin.isTTY) return { raw: "", data: {} };
  return await new Promise((resolve) => {
    const chunks = [];
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString();
      let data = {};
      try {
        data = JSON.parse(raw || "{}") || {};
      } catch { /* malformed payload: render what we can */ }
      resolve({ raw, data });
    };
    const timer = setTimeout(settle, 250);
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () => { clearTimeout(timer); settle(); });
    process.stdin.on("error", () => { clearTimeout(timer); settle(); });
  });
}

function forwardToOrca(raw, stdin) {
  if (!raw || isAgy(stdin)) return;
  const hook = join(HOME, ".orca", "agent-hooks", "claude-statusline.sh");
  if (!existsSync(hook)) return;
  try {
    const child = spawn("/bin/sh", [hook], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.on("error", () => {});
    child.stdin.on("error", () => {});
    child.stdin.end(raw);
    child.unref();
  } catch { /* best effort */ }
}

// --------------------------------------------------------- CLI segments

function pathSegment(stdin) {
  const dir = stdin.workspace?.current_dir || stdin.cwd;
  if (typeof dir !== "string" || !dir) return null;
  const short = dir === HOME ? "~" : dir.startsWith(HOME + "/") ? "~" + dir.slice(HOME.length) : dir;
  return blue(short);
}

function contextRemaining(stdin) {
  const cw = stdin.context_window;
  if (!cw || typeof cw !== "object") return null;
  const remaining = num(cw.remaining_percentage);
  if (remaining !== null) return clampPct(remaining);
  const usedPct = num(cw.used_percentage);
  if (usedPct !== null) return clampPct(100 - usedPct);
  const used = num(cw.total_input_tokens);
  const size = num(cw.context_window_size);
  if (used !== null && size !== null && size > 0) return clampPct(100 - (used / size) * 100);
  return null;
}

function thinkingLabel(stdin, modelName) {
  if (stdin.thinking?.enabled === false) return "think off";
  const raw = typeof stdin.effort?.level === "string"
    ? stdin.effort.level
    : typeof stdin.model?.effort === "string"
      ? stdin.model.effort
      : "";
  const level = raw.trim();
  if (!level) return null;
  if (modelName && modelName.toLowerCase().includes(`(${level.toLowerCase()})`)) return null;
  return level;
}

function modelCtxSegment(stdin) {
  const name = typeof stdin.model?.display_name === "string" ? stdin.model.display_name.trim() : "";
  const think = thinkingLabel(stdin, name);
  const remaining = contextRemaining(stdin);
  const bits = [
    name ? cyan(name) : null,
    think ? c("35", think) : null,
    remaining === null ? null : byRemaining(remaining, `ctx ${remaining}% left`),
  ].filter(Boolean);
  return bits.length ? bits.join(dim(" · ")) : null;
}

function resetCountdown(resetsAt) {
  let ms = null;
  if (typeof resetsAt === "number" && Number.isFinite(resetsAt)) {
    ms = resetsAt < 1e12 ? resetsAt * 1000 : resetsAt;
  } else if (typeof resetsAt === "string") {
    const parsed = Date.parse(resetsAt);
    if (Number.isFinite(parsed)) ms = parsed;
  }
  if (ms === null) return null;
  const mins = Math.round((ms - Date.now()) / 60_000);
  if (mins <= 0) return null;
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h${String(mins % 60).padStart(2, "0")}m`;
  return `${Math.floor(hours / 24)}d${hours % 24}h`;
}

function quotaSegment(label, window) {
  const used = num(window?.used_percentage);
  if (used === null) return null;
  const remaining = clampPct(100 - used);
  const reset = resetCountdown(window.resets_at);
  return byRemaining(remaining, `${label} ${remaining}%${reset ? ` · ${reset}` : ""}`);
}

function parseAgyBucket(id) {
  const s = String(id);
  const pool = /^3p-/i.test(s) ? "3p" : /^(?:gemini|antigravity)-/i.test(s) ? "1p" : null;
  const rawWin = s.replace(/^(?:3p|gemini|antigravity)-/i, "");
  let win = rawWin;
  if (/^weekly$/i.test(rawWin)) win = "wk";
  else if (/^daily$/i.test(rawWin)) win = "1d";
  else if (/^five[_-]?hour$/i.test(rawWin)) win = "5h";
  return { pool, win };
}

function bucketReset(bucket) {
  const resetSec = num(bucket.reset_in_seconds);
  return resetCountdown(bucket.reset_time)
    || (resetSec !== null ? resetCountdown(Date.now() + resetSec * 1000) : null);
}

function isGeminiModel(stdin) {
  const id = `${stdin.model?.id || ""} ${stdin.model?.display_name || ""}`;
  return /gemini|orchestrator/i.test(id);
}

function quotaSegments(stdin) {
  if (stdin.rate_limits && typeof stdin.rate_limits === "object") {
    return [
      quotaSegment("5h", stdin.rate_limits.five_hour),
      quotaSegment("wk", stdin.rate_limits.seven_day),
    ].filter(Boolean);
  }
  if (stdin.quota && typeof stdin.quota === "object") {
    const byWin = new Map();
    const standalone = [];
    for (const [id, bucket] of Object.entries(stdin.quota)) {
      if (!bucket || typeof bucket !== "object" || bucket.disabled) continue;
      const frac = num(bucket.remaining_fraction);
      if (frac === null) continue;
      const entry = { id, remaining: clampPct(frac * 100), reset: bucketReset(bucket) };
      const { pool, win } = parseAgyBucket(id);
      if (pool) {
        if (!byWin.has(win)) byWin.set(win, {});
        byWin.get(win)[pool] = entry;
      } else {
        standalone.push(entry);
      }
    }

    const winOrder = { "5h": 0, "1d": 1, wk: 2 };
    const sortedWins = [...byWin.keys()].sort((a, b) => (winOrder[a] ?? 9) - (winOrder[b] ?? 9));
    const prefer1p = isGeminiModel(stdin);
    const out = [];

    for (const win of sortedWins) {
      const pair = byWin.get(win);
      if (pair["1p"] && pair["3p"]) {
        const p1 = pair["1p"];
        const p3 = pair["3p"];
        const reset = prefer1p ? (p1.reset || p3.reset) : (p3.reset || p1.reset);
        out.push(
          dim(`1p/3p-${win}: `)
            + byRemaining(p1.remaining, `${p1.remaining}%`)
            + dim("/")
            + byRemaining(p3.remaining, `${p3.remaining}%`)
            + (reset ? dim(` · ${reset}`) : ""),
        );
      } else {
        const only = pair["1p"] || pair["3p"];
        const label = pair["3p"] ? `3p-${win}` : win;
        out.push(byRemaining(only.remaining, `${label} ${only.remaining}%${only.reset ? ` · ${only.reset}` : ""}`));
      }
    }

    for (const e of standalone) {
      out.push(byRemaining(e.remaining, `${e.id} ${e.remaining}%${e.reset ? ` · ${e.reset}` : ""}`));
    }
    return out;
  }
  return [];
}

function costSegment(stdin) {
  const cost = stdin.cost;
  if (!cost || typeof cost !== "object") return null;
  const usd = num(cost.total_usd) ?? num(cost.total_cost_usd);
  if (usd === null || usd < 0) return null;
  const formatted = usd > 0 && usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2);
  return dim(`${cost.estimated ? "~$" : "$"}${formatted}`);
}

// --------------------------------------------------- OpenViking segments

const expandHome = (p) => p.replace(/^~(?=$|\/)/, HOME);
const OV_HOME = process.env.OPENVIKING_HOME?.trim()
  ? expandHome(process.env.OPENVIKING_HOME.trim())
  : join(HOME, ".openviking");
const STATE_DIR = join(OV_HOME, "state");

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
}

function readJsonState(name, { maxAgeMs } = {}) {
  const parsed = readJson(join(STATE_DIR, name));
  if (!parsed) return null;
  if (maxAgeMs && typeof parsed.ts === "number" && Date.now() - parsed.ts > maxAgeMs) return null;
  return parsed;
}

function envBool(name) {
  const v = (process.env[name] || "").trim().toLowerCase();
  if (v === "0" || v === "false" || v === "no") return false;
  if (v === "1" || v === "true" || v === "yes") return true;
  return undefined;
}

function loadOvConfig() {
  const enabled = envBool("OPENVIKING_MEMORY_ENABLED");
  if (enabled === false) return null;

  const cli = readJson(expandHome(process.env.OPENVIKING_CLI_CONFIG_FILE || join(OV_HOME, "ovcli.conf")));
  const ov = readJson(expandHome(process.env.OPENVIKING_CONFIG_FILE || join(OV_HOME, "ov.conf")));
  if (ov?.claude_code?.enabled === false && enabled !== true) return null;

  const server = ov?.server || {};
  let baseUrl = process.env.OPENVIKING_URL || process.env.OPENVIKING_BASE_URL || cli?.url || server.url;
  if (!baseUrl && server.host && server.port) {
    const host = server.host === "0.0.0.0" ? "127.0.0.1" : server.host;
    baseUrl = `http://${host}:${server.port}`;
  }
  if (!baseUrl) return null;

  return {
    baseUrl: String(baseUrl).replace(/\/+$/, ""),
    apiKey: process.env.OPENVIKING_API_KEY || process.env.OPENVIKING_BEARER_TOKEN
      || cli?.api_key || server.root_api_key || "",
  };
}

async function probeServer(cfg) {
  const cacheFile = join(STATE_DIR, "server-probe.json");
  const cached = readJson(cacheFile);
  if (cached && typeof cached.ts === "number" && Date.now() - cached.ts < PROBE_TTL_MS
    && cached.base_url === cfg.baseUrl) {
    return cached;
  }

  const headers = { "Content-Type": "application/json" };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

  const t0 = Date.now();
  let healthy = false;
  let error;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(`${cfg.baseUrl}/health`, { headers, signal: controller.signal });
    healthy = res.ok;
    if (!healthy) error = `health_${res.status}`;
  } catch (err) {
    error = err?.name === "AbortError" ? "timeout" : (err?.message || "unreachable");
  } finally {
    clearTimeout(timer);
  }

  const payload = { healthy, latency_ms: Date.now() - t0, base_url: cfg.baseUrl, error, ts: Date.now() };
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(cacheFile, JSON.stringify(payload));
  } catch { /* best effort */ }
  return payload;
}

async function ovSegments(stdin) {
  if (process.env.OPENVIKING_STATUSLINE === "off") return [];
  const cfg = loadOvConfig();
  if (!cfg) return [dim("OV –")];

  const sessionId = stdin.session_id;
  const parts = [];

  const probe = await probeServer(cfg);
  if (probe.healthy) {
    parts.push(green("OV ✓"));
  } else if (probe.error === "timeout") {
    parts.push(yellow("OV ⚠ slow"));
  } else {
    parts.push(red("OV ✗ offline"));
  }

  if (!isAgy(stdin)) {
    const recall = readJsonState("last-recall.json", { maxAgeMs: STATE_MAX_AGE_MS });
    if (recall && recall.reason === "ok" && recall.count > 0) {
      parts.push(dim(`↩ ${recall.count} mem`
        + (typeof recall.latency_ms === "number" ? ` · ${recall.latency_ms}ms` : "")));
    }
  }

  const capture = readJsonState("last-capture.json", { maxAgeMs: STATE_MAX_AGE_MS });
  if (capture && capture.cc_session_id === sessionId) {
    const archived = Number(capture.commit_count || 0);
    const archivedTail = archived > 0 ? ` · ${archived} arch` : "";
    if (capture.committed) {
      parts.push(dim(`✎ committed${archivedTail}`));
    } else if (capture.pending_tokens > 0) {
      parts.push(dim(`✎ ${human(capture.pending_tokens)}/${human(capture.commit_threshold)}${archivedTail}`));
    } else if (archived > 0) {
      parts.push(dim(`✎ ${archived} arch`));
    }
    if (Number(capture.turns_failed) > 0) {
      parts.push(red(`✗ ${capture.turns_failed} dropped`));
    }
  }

  const sessionEvent = readJsonState("last-session-event.json", { maxAgeMs: SESSION_EVENT_MAX_AGE_MS });
  if (sessionEvent && sessionEvent.cc_session_id === sessionId) {
    parts.push(cyan(`🔗 ${sessionEvent.source === "compact" ? "compact" : "resumed"}`));
  }

  const daily = readJsonState("daily-stats.json");
  if (daily && daily.date === new Date().toISOString().slice(0, 10) && Number(daily.archives) > 0) {
    parts.push(dim(`+${daily.archives} today`));
  }

  return parts;
}

// ---------------------------------------------------------------- render

function resolveMaxWidth(stdin) {
  const envWidth = Number(process.env.STATUSLINE_MAX_WIDTH);
  if (Number.isFinite(envWidth) && envWidth > 0) return envWidth;
  const termWidth = num(stdin?.terminal_width);
  if (termWidth !== null && termWidth > 20) return Math.min(DEFAULT_MAX_WIDTH, termWidth);
  return DEFAULT_MAX_WIDTH;
}

function truncate(line, maxWidth) {
  // eslint-disable-next-line no-control-regex
  const visible = line.replace(/\x1b\[[0-9;]*m/g, "");
  if (visible.length <= maxWidth) return line;
  let out = "";
  let visibleLen = 0;
  let i = 0;
  while (i < line.length && visibleLen < maxWidth - 1) {
    if (line[i] === "\x1b") {
      // eslint-disable-next-line no-control-regex
      const m = line.slice(i).match(/^\x1b\[[0-9;]*m/);
      if (m) { out += m[0]; i += m[0].length; continue; }
    }
    out += line[i];
    visibleLen++;
    i++;
  }
  return out + "…" + (COLOR ? `${ESC}0m` : "");
}

async function main() {
  const { raw, data: stdin } = await readStdin();
  forwardToOrca(raw, stdin);

  const parts = [
    pathSegment(stdin),
    modelCtxSegment(stdin),
    ...quotaSegments(stdin),
    costSegment(stdin),
    ...(await ovSegments(stdin).catch(() => [])),
  ].filter(Boolean);

  process.stdout.write(truncate(parts.join(dim(" │ ")), resolveMaxWidth(stdin)));
}

main().catch(() => { /* statusline must never crash the host CLI */ });
