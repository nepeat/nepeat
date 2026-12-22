import { shortPublicText } from './progress.js';
import { mayContainCredential } from './public-text.js';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';

const exec = promisify(execFile);
// Carries Orca's machine-readable error code (for example no_active_sender_terminal).
export class OrcaError extends Error {
  constructor(readonly code?: string) { super('Orca could not complete the request.'); }
}

// Runs without the caller's Orca terminal identity: catbot is a headless service.
export async function orca(args: string[], timeout = 10000) {
  let stdout: string;
  try {
    ({ stdout } = await exec(process.env.CATBOT_ORCA_BIN || '/run/current-system/sw/bin/orca', [...args, '--json'], { timeout, maxBuffer: 8 * 1024 * 1024,
      env: { HOME: process.env.HOME, PATH: process.env.PATH, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } }));
  } catch (error) {
    let code: unknown;
    try { code = JSON.parse((error as { stdout?: string }).stdout ?? '').error?.code; } catch { /* not a JSON reply */ }
    if (typeof code === 'string') throw new OrcaError(code);
    throw error;
  }
  const response = JSON.parse(stdout);
  if (!response.ok) throw new OrcaError(typeof response.error?.code === 'string' ? response.error.code : undefined);
  return response.result;
}

export interface Snapshot { id: string; title: string; state: string; digest: string; publicNote?: string }
async function roster(run = orca) {
  const [agents, terminals] = await Promise.all([run(['agent', 'list']), run(['terminal', 'list'])]);
  if (agents.truncated || terminals.truncated) throw new Error('Orca returned an incomplete session list.');
  return { agents: agents.agents, terminals: terminals.terminals };
}

export async function sessionCounts(run = orca) {
  const { agents, terminals } = await roster(run);
  const chats = new Set<string>();
  const panes = new Set<string>();
  for (const a of agents) if (a.kind === 'chat' && a.orcaSessionId) chats.add(a.orcaSessionId);
  for (const t of terminals) if (t.agentIdentity && t.connected && !t.orphaned) panes.add(t.tabId + ':' + t.leafId);
  return { open: chats.size + panes.size, nativeChats: chats.size, agentTerminals: panes.size };
}

export async function sessions(): Promise<Snapshot[]> {
  const { agents, terminals } = await roster();
  const panes = new Set<string>();
  for (const t of terminals) if (t.connected && !t.orphaned) panes.add(t.tabId + ':' + t.leafId);
  const live = new Map<string, Snapshot>();
  for (const a of agents) {
    if (!a.orcaSessionId || (a.kind === 'terminal' && !panes.has(a.paneKey))) continue;
    live.set(a.orcaSessionId, { id: a.orcaSessionId, title: String(a.title || a.agent || 'Session'),
      state: a.state || 'unknown', publicNote: mayContainCredential(a.lastAssistantMessage ?? '') ? undefined : shortPublicText(a.lastAssistantMessage), digest: a.lastAssistantMessage ? createHash('sha256').update(a.lastAssistantMessage).digest('hex') : '' });
  }
  return [...live.values()];
}

interface PublicEntry { kind: string; role?: string; state?: string }

export async function focusCheckIn(session: Snapshot, run = orca) {
  const status = session.title + ' is still working.';
  try {
    const history = await run(['agent','read','orca_session_id:' + session.id,'--limit','20']);
    if (history.state !== 'working' || !Array.isArray(history.entries)) return status;
    const entries: PublicEntry[] = history.entries;
    let steps = 0;
    let sawCaller = false;
    for (const entry of entries) {
      if (entry.kind === 'message' && entry.role === 'user') {
        steps = 0;
        sawCaller = true;
      } else if (entry.kind === 'tool' && sawCaller) {
        steps++;
      }
    }
    if (steps) return status + ' This turn has recorded ' + steps + (steps === 1 ? ' tool step.' : ' tool steps.');
  } catch { /* The roster still confirms the session state if its history is unavailable. */ }
  return status;
}

