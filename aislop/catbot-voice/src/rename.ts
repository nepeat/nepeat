import { orca } from './orca.js';
import { liveTerminal, showSession } from './session-address.js';

export async function renameSession(id: string, title: string, run = orca) {
  const session = await showSession(id, run);

  if (session.kind === 'chat') {
    await run(['chat', 'rename', '--session', id, '--name', title]);
  } else if (session.kind === 'terminal') {
    const { target, terminals } = await liveTerminal(session, run);
    const split = terminals.some(t => t.tabId === target.tabId && t.leafId !== target.leafId);
    await run(['terminal', split ? 'set-pane-title' : 'rename', '--terminal', target.handle, '--title', title]);
  } else {
    throw new Error('Orca returned an unknown session kind.');
  }

  const refreshed = await showSession(id, run).catch(() => undefined);
  const titles = refreshed?.places.map(p => p.title) ?? [];
  if (!titles.includes(title)) throw new Error('Orca accepted the rename, but its session roster has not confirmed the new title.');
  return { id, title };
}
