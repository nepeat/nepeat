import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { workers } from './project-models.js';
import { model, SolSession } from './sol.js';
import { sessions, type Snapshot } from './orca.js';
import { fleet } from './fleet.js';
import type { PackAgent } from './watches.js';

interface Receipt {
  kind: 'driver' | 'worker'; session: string | null; title: string;
  model: string | null; status: string; note: string | null; spoken_at: number;
}

// A monitor can be opened before the first voice call, including on an older database.
function rows<T>(path: string, table: string, sql: string): T[] {
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)) {
      return db.prepare(sql).all() as T[];
    }
    return [];
  } finally { db.close(); }
}
function row<T>(path: string, table: string, sql: string): T | undefined {
  return rows<T>(path, table, sql)[0];
}

function packView(base: string, live?: Snapshot[]) {
  const pack = rows<PackAgent>(base + '.watches.sqlite', 'pack', 'SELECT launch,session,title,model,created FROM pack ORDER BY created DESC,rowid DESC');
  if (!pack.length) return [];
  if (!live) return ['', 'agents', '  roster unavailable'];
  const { agents, moreAgents, running, limit } = fleet({ pack: () => pack, context: () => ({ all: true, focus: null, recent: null, watching: [] }) }, live);
  return ['', 'agents · ' + running + ' of ' + limit + ' running',
    ...agents.flatMap(a => ['  ' + (a.needsCaller ? '! ' : '') + line(a.title) + (a.model ? ' · ' + line(a.model) : '') + ' · ' + line(a.state),
      ...(a.latest ? ['    ' + line(a.latest)] : [])]),
    ...(moreAgents ? ['  and ' + moreAgents + ' more'] : [])];
}

function friendly(id: string) {
  const worker = workers.find(w => w.model === id);
  return worker ? worker.family + ' ' + worker.version + ' · ' + worker.agent : id;
}

// Session titles and public messages may contain control characters. Render plain terminal text.
function line(value: string) {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
}

export async function workView(base: string, roster = sessions) {
  const selected = row<{model: string}>(base + '.voice.sqlite', 'driver', 'SELECT model FROM driver WHERE id=1');
  const work = row<Receipt>(base + '.watches.sqlite', 'voice_work',
    'SELECT * FROM voice_work ORDER BY spoken_at DESC,rowid DESC LIMIT 1');
  const lines = ['catbot voice', '', 'selected driver', '  ' + friendly(selected?.model ?? model), '', 'last work request'];
  if (!work) return [...lines, '  waiting for the first request'].join('\n');
  const live = await roster().catch(() => undefined);
  let title = work.title;
  let state = work.status;
  let note = work.note;
  if (work.kind === 'worker' && work.session) {
    const session = live?.find(s => s.id === work.session);
    if (session) {
      title = session.title;
      state += ' · ' + session.state;
      note = session.publicNote ?? null;
    } else state += live ? ' · no longer listed' : ' · roster unavailable';
  }
  lines.push('  ' + line(title) + (work.model ? ' · ' + line(friendly(work.model)) : ''),
    '  ' + line(state) + ' · ' + new Date(work.spoken_at).toLocaleTimeString(),
    ...(work.session ? ['  ' + line(work.session)] : []), '', 'latest public update', '  ' + line(note ?? 'no public update yet'), ...packView(base, live));
  return lines.join('\n');
}

export async function watchWork(controller: string) {
  const { base } = SolSession.stateBase(controller);
  if (!process.stdout.isTTY) {
    console.log(await workView(base));
    return;
  }
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once('SIGTERM', abort);
  process.once('SIGINT', abort);
  let previous = '';
  process.stdout.write('\x1b[?1049h\x1b[?25l');
  try {
    while (!stop.signal.aborted) {
      const view = await workView(base).catch(() => 'catbot voice\n\nlocal state temporarily unavailable');
      if (view !== previous) {
        process.stdout.write('\x1b[H\x1b[2J' + view + '\n');
        previous = view;
      }
      await delay(3000, undefined, { signal: stop.signal }).catch(() => {});
    }
  } finally {
    process.stdout.write('\x1b[?25h\x1b[?1049l');
    process.off('SIGTERM', abort);
    process.off('SIGINT', abort);
  }
}
