import type { Snapshot } from './orca.js';
import { workers } from './project-models.js';
import type { Change, Watches } from './watches.js';

export const maxAgents = () => {
  const limit = Number(process.env.CATBOT_MAX_AGENTS || 6);
  return Number.isInteger(limit) && limit > 0 ? limit : 6;
};
const needsCaller = (state: string) => state === 'blocked' || state === 'waiting';
export const isRunning = (state: string) => state === 'working' || needsCaller(state);
const rank = (state: string) => needsCaller(state) ? 0 : state === 'working' ? 1 : 2;

export function modelName(id: string | null) {
  const worker = workers.find(w => w.model === id);
  return worker ? worker.family + ' ' + worker.version : id;
}

// Agents Catbot started come first, with what each last said. Other sessions are only named.
export function fleet(store: Pick<Watches, 'pack' | 'context'>, live: Snapshot[]) {
  const byId = new Map(live.map(row => [row.id, row]));
  const pack = store.pack();
  const mine = new Set(pack.map(agent => agent.session));
  const agents = pack.flatMap(agent => {
    const row = agent.session ? byId.get(agent.session) : undefined;
    return row ? [{ id: row.id, title: row.title, model: modelName(agent.model), state: row.state,
      needsCaller: needsCaller(row.state), latest: row.publicNote ?? null }] : [];
  }).sort((a, b) => rank(a.state) - rank(b.state));
  const others = live.filter(row => !mine.has(row.id)).sort((a, b) => rank(a.state) - rank(b.state));
  return { focus: byId.get(store.context().focus ?? '')?.title ?? null, limit: maxAgents(),
    running: agents.filter(agent => isRunning(agent.state)).length,
    agents: agents.slice(0, 12), moreAgents: Math.max(0, agents.length - 12),
    otherSessions: others.slice(0, 8).map(({ title, state }) => ({ title, state })), moreOtherSessions: Math.max(0, others.length - 8) };
}

function list(names: string[]) {
  return names.length < 3 ? names.join(' and ') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);
}

// Pick one comfortable announcement. Sessions that need the caller go first and alone. Plain state
// changes share a sentence. At most three detailed notes are read, and the rest stay pending.
export function nextNotice(notices: Change[]) {
  const urgent = notices.filter(change => needsCaller(change.after.state) && change.before.state !== change.after.state);
  const pool = urgent.length ? urgent : notices;
  const plain = new Map<string, Change[]>();
  const detailed: Change[] = [];
  for (const change of pool) {
    const { title, state } = change.after;
    if (change.notice === title + ' is ' + state + '.') plain.set(state, [...plain.get(state) ?? [], change]);
    else detailed.push(change);
  }
  const lines: string[] = [];
  const changes = detailed.slice(0, 3);
  for (const [state, group] of plain) {
    const names = group.map(change => change.after.title);
    lines.push(names.length > 5 ? names.length + ' sessions are ' + state + ', including ' + list(names.slice(0, 3)) + '.'
      : list(names) + (names.length === 1 ? ' is ' : ' are ') + state + '.');
    changes.push(...group);
  }
  lines.unshift(...detailed.slice(0, 3).map(change => change.notice!));
  return { urgent: urgent.length > 0, changes, line: lines.join(' ') };
}
