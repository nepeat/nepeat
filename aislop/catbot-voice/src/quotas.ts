import { spawn } from 'node:child_process';
import { tmpdir, homedir, userInfo } from 'node:os';
import { createInterface } from 'node:readline';
import { z } from 'zod';

type Provider = 'codex' | 'claude';
const window = z.object({ usedPercent: z.number(), windowDurationMins: z.number().nullish(), resetsAt: z.number().nullish() });
const bucket = z.object({ limitId: z.string().nullish(), primary: window.nullish(), secondary: window.nullish() });
const codexUsage = z.object({
  rateLimits: bucket, rateLimitsByLimitId: z.record(z.string(), bucket).nullish(),
  rateLimitResetCredits: z.object({ availableCount: z.number(), credits: z.array(z.object({
    status: z.string(), expiresAt: z.number().nullable(),
  })).nullish() }).nullish(),
});
const claudeWindow = z.object({ utilization: z.number().nullable(), resets_at: z.string().nullable() });
const claudeUsage = z.object({
  rate_limits_available: z.boolean(), rate_limits: z.object({
    limits: z.array(z.object({ kind: z.string(), percent: z.number().nullish(), resets_at: z.string().nullish(),
      scope: z.object({ model: z.object({ display_name: z.string().nullish() }).nullish() }).nullish() })).nullish(),
    five_hour: claudeWindow.nullish(), seven_day: claudeWindow.nullish(),
    seven_day_sonnet: claudeWindow.nullish(), seven_day_opus: claudeWindow.nullish(),
  }).nullish(),
});

function localTime(epoch: number) {
  return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric',
    minute: '2-digit', second: '2-digit', timeZoneName: 'short' }).format(epoch);
}
function windowTime(value?: string | number | null) {
  if (value == null) return null;
  const date = typeof value === 'number' ? value * 1000 : Date.parse(value);
  return Number.isFinite(date) ? localTime(date) : null;
}

export function codexQuotas(raw: unknown) {
  const data = codexUsage.parse(raw);
  const buckets = Object.entries(data.rateLimitsByLimitId ?? {});
  if (!buckets.length) buckets.push([data.rateLimits.limitId ?? 'codex', data.rateLimits]);
  const credits = data.rateLimitResetCredits;
  return {
    windows: buckets.flatMap(([name, b]) => [b.primary,b.secondary].flatMap(w => w ? [{
      name, durationMinutes: w.windowDurationMins, usedPercent: w.usedPercent, resetsAt: windowTime(w.resetsAt),
    }] : [])),
    resetCredits: credits ? { available: credits.availableCount, expirations: credits.credits?.filter(c => c.status === 'available')
      .sort((a,b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity))
      .map(c => c.expiresAt === null ? 'no expiry reported' : windowTime(c.expiresAt)) ?? null } : null,
  };
}

export function claudeQuotas(raw: unknown) {
  const data = claudeUsage.parse(raw);
  const rates = data.rate_limits;
  if (!data.rate_limits_available || !rates) throw new Error('Quota information unavailable');
  const windows = rates.limits?.map(w => ({ name: w.kind, model: w.scope?.model?.display_name ?? null,
    usedPercent: w.percent ?? null, resetsAt: windowTime(w.resets_at) })) ?? [];
  if (!windows.length) {
    for (const name of ['five_hour','seven_day','seven_day_sonnet','seven_day_opus'] as const) {
      const w = rates[name];
      if (w) windows.push({ name, model: null, usedPercent: w.utilization, resetsAt: windowTime(w.resets_at) });
    }
  }
  return { windows };
}

// Ask the signed-in CLIs over their read-only status protocols. Neither request starts a model turn.
async function readQuota(provider: Provider, signal?: AbortSignal) {
  const isCodex = provider === 'codex';
  const args = isCodex ? ['app-server','--stdio'] : ['-p','--verbose','--input-format','stream-json',
    '--output-format','stream-json','--no-session-persistence','--strict-mcp-config','--tools','','--settings','{"disableAllHooks":true}'];
  const deadline = AbortSignal.timeout(15000);
  const stop = signal ? AbortSignal.any([deadline, signal]) : deadline;
  stop.throwIfAborted();
  const child = spawn(`/etc/profiles/per-user/${userInfo().username}/bin/${provider}`, args, { cwd: tmpdir(),
    env: { HOME: homedir(), PATH: process.env.PATH, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR },
    stdio: ['pipe','pipe','ignore'] });
  const kill = () => { child.kill('SIGKILL'); };
  stop.addEventListener('abort', kill, {once:true});
  const lines = createInterface({input:child.stdout});
  const reader = lines[Symbol.asyncIterator]();
  child.on('error', () => lines.close());
  child.stdin.on('error', kill);
  const send = (value: unknown) => child.stdin.write(JSON.stringify(value) + '\n');
  async function request(id: number, method: string) {
    if (isCodex) send({id,method, ...(id === 1 && {params:{clientInfo:{name:'catbot-voice',version:'0.1.0'},capabilities:{experimentalApi:true}}})});
    else send({type:'control_request',request_id:String(id),request:{subtype:method,...(id === 2 && {skip_behaviors:true})}});
    for (;;) {
      const line = await reader.next();
      if (line.done) throw new Error('CLI disconnected');
      const msg = JSON.parse(line.value);
      if (isCodex && msg.id === id) {
        if (msg.error) throw new Error('Codex usage request failed');
        return msg.result;
      }
      if (!isCodex && msg.type === 'control_response' && msg.response?.request_id === String(id)) {
        if (msg.response.subtype !== 'success') throw new Error('Claude usage request failed');
        return msg.response.response;
      }
    }
  }
  try {
    await request(1,'initialize');
    if (isCodex) send({method:'initialized'});
    const result = await request(2,isCodex ? 'account/rateLimits/read' : 'get_usage');
    return isCodex ? codexQuotas(result) : claudeQuotas(result);
  } finally {
    stop.removeEventListener('abort', kill);
    lines.close();
    child.stdin.end();
    child.kill('SIGTERM');
    const forceExit = setTimeout(kill, 1000).unref();
    child.once('close', () => clearTimeout(forceExit));
  }
}

export async function accountQuotas(provider: Provider | 'both', signal?: AbortSignal) {
  const providers: Provider[] = provider === 'both' ? ['codex','claude'] : [provider];
  return Object.fromEntries(await Promise.all(providers.map(async name => {
    try { return [name, await readQuota(name, signal)]; }
    catch { return [name, {error:'Current quota information is unavailable from the signed-in CLI.'}]; }
  })));
}
