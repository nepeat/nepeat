import { orca } from './orca.js';

interface SessionPlace { paneKey: string; title: string }
export interface Terminal { handle: string; tabId: string; leafId: string; connected: boolean; orphaned: boolean }
export interface OrcaSession { orcaSessionId: string; kind: string; places: SessionPlace[] }

export async function showSession(id: string, run = orca): Promise<OrcaSession> {
  const session = await run(['agent', 'show', 'orca_session_id:' + id]);
  if (session.orcaSessionId !== id || !session.places?.length) throw new Error('That session is no longer open.');
  return session;
}

// The single connected pane that hosts a terminal session, plus the terminal list it came from.
export async function liveTerminal(session: OrcaSession, run = orca) {
  const listing = await run(['terminal', 'list']);
  if (listing.truncated) throw new Error('Orca returned an incomplete terminal list.');
  const terminals: Terminal[] = listing.terminals;
  const panes = new Set(session.places.map(place => place.paneKey));
  const matches = terminals.filter(t => t.connected && !t.orphaned && panes.has(t.tabId + ':' + t.leafId));
  if (matches.length !== 1) throw new Error('Could not identify a single live pane for this session.');
  return { target: matches[0], terminals };
}

// A native chat takes messages by session ID through agent send, which needs no caller terminal.
// Orca refuses terminal agents by ID, so a terminal agent is addressed by its pane's handle.
export async function messageAddress(id: string, run = orca) {
  const session = await showSession(id, run);
  if (session.kind === 'chat') return 'orca_session_id:' + id;
  if (session.kind === 'terminal') {
    const { target } = await liveTerminal(session, run);
    if (!/^term_[\w-]+$/.test(target.handle)) throw new Error('Orca returned an unusable terminal handle.');
    return target.handle;
  }
  throw new Error('Orca returned an unknown session kind.');
}

export const followUpUnavailable = 'Voice follow-ups to this terminal session are unavailable: Orca accepts ' +
  'orchestration mail only from a live Orca terminal, and catbot runs as a headless service. Nothing was sent. ' +
  'Briefly tell the caller the message did not go through and name the existing Orca tab where they can continue.';

// Orchestration mail is the only agent-bound prompt path to a terminal agent. Typing into the pane
// (terminal send) could reach a shell, and --from with another pane's handle would act on its
// mailbox, so neither is used. Success means Orca queued the message, not that the agent read it.
export async function sendPrompt(id: string, prompt: string, run = orca, steer = false) {
  const to = await messageAddress(id, run);
  let message;
  if (to.startsWith('orca_session_id:')) {
    message = await run(['agent', 'send', '--id', to, '--text', prompt, ...(steer ? ['--now'] : [])]);
    return { to, delivery: steer ? 'steered' as const : 'queued' as const, message,
      note: 'The chat accepted this message. Whether the agent has read it is unconfirmed.' };
  }
  try {
    message = await run(['orchestration', 'send', '--to', to, '--subject', 'Voice follow-up', '--body', prompt]);
  } catch (error) {
    if ((error as { code?: string }).code === 'no_active_sender_terminal') throw new Error(followUpUnavailable);
    throw error;
  }
  return { to, delivery: 'queued' as const, message,
    note: 'Orca queued this in the agent’s mailbox and notifies it. Whether the agent has read it is unconfirmed.' };
}
