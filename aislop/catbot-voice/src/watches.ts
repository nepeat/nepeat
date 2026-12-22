import { createHash } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Snapshot } from './orca.js';

// Preserve the existing module interface for callers of the watch and roster API.
export { orca, OrcaError, sessionCounts, sessions, focusCheckIn, type Snapshot } from './orca.js';

type Watch = Snapshot & { enabled: number; revision: string };
interface Policy { initialized: number; all_sessions: number; focus: string | null; recent: string | null }
export interface Change { before: Watch; after: Snapshot; notice?: string }

export type RoutingContext = ReturnType<Watches['context']>;
export interface Assignment { task: string; worker?: string; workspace?: string }
export interface LaunchSelection { worker?: string; workspace?: string; assignments?: Assignment[] }
export interface PackAgent { launch: string; session: string | null; title: string; model: string | null; created: number }
// Whether each session in the current roster is running, and how many of Catbot's agents may run at once.
export interface Room { live: Map<string, boolean>; limit: number }
interface Launch { operation: string; part: number; title: string; brief: string; model?: string }

// One caller request can start several projects. Each part has its own stable launch ID, so a
// retry replays that part and can never be mistaken for a different project.
export function launchId(operation: string, part = 1) {
  if (part === 1) return operation;
  return operation.slice(0, 13) + '-' + createHash('sha256').update(operation + '/' + part).digest('hex').slice(0, 32);
}
export interface SpokenRoute { at: number; context?: RoutingContext }

export class Watches {
  private db: DatabaseSync;
  constructor(path: string) {
    closeSync(openSync(path, 'a', 0o600));
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS voice_work (
        operation TEXT PRIMARY KEY, spoken_at INTEGER NOT NULL, implicit_target TEXT,
        kind TEXT NOT NULL, session TEXT, title TEXT NOT NULL, model TEXT, status TEXT NOT NULL, note TEXT);
      CREATE TABLE IF NOT EXISTS project_selections (
        operation TEXT PRIMARY KEY REFERENCES voice_work(operation) ON DELETE CASCADE,
        worker TEXT, workspace TEXT, attempted INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS pack (
        launch TEXT PRIMARY KEY, operation TEXT NOT NULL, part INTEGER NOT NULL, fingerprint TEXT NOT NULL,
        session TEXT, title TEXT NOT NULL, model TEXT, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS pack_session ON pack(session);
      CREATE TABLE IF NOT EXISTS policy (id INTEGER PRIMARY KEY CHECK(id=1), all_sessions INTEGER, focus TEXT, recent TEXT, initialized INTEGER);
      INSERT OR IGNORE INTO policy VALUES(1,1,NULL,NULL,0);
      CREATE TABLE IF NOT EXISTS transcript_launches (operation TEXT PRIMARY KEY, session TEXT, title TEXT);
      CREATE TABLE IF NOT EXISTS watches (id TEXT PRIMARY KEY, title TEXT, state TEXT, digest TEXT, enabled INTEGER, revision TEXT);
      CREATE INDEX IF NOT EXISTS live_watches ON watches(title,id) WHERE enabled=1 AND state <> 'not listed';`);
    this.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(project_selections)').all();
      if (!columns.some(column => column.name === 'assignments')) this.db.exec('ALTER TABLE project_selections ADD COLUMN assignments TEXT');
    });
  }
  close() { this.db.close(); }

  beginWork(operation: string, route: SpokenRoute, model: string, session: string, selection?: LaunchSelection) {
    const context = route.context;
    const listed = context?.watching.filter(row => row.state !== 'not listed');
    const implicit = context?.focus ?? context?.recent ?? (listed?.length === 1 ? listed[0].id : null);
    this.transaction(() => {
      this.db.prepare("INSERT INTO voice_work VALUES(?,?,?,'driver',?,'Voice driver',?,'submitted',NULL)")
        .run(operation, route.at, implicit, session, model);
      this.db.prepare('INSERT INTO project_selections (operation,worker,workspace,assignments) VALUES(?,?,?,?)')
        .run(operation, selection?.worker ?? null, selection?.workspace ?? null,
          selection?.assignments?.length ? JSON.stringify(selection.assignments) : null);
      this.db.exec('DELETE FROM voice_work WHERE rowid IN (SELECT rowid FROM voice_work ORDER BY spoken_at DESC,rowid DESC LIMIT -1 OFFSET 128)');
    });
  }

  // With separate assignments, part N carries the caller's choices for assignment N only.
  launchSelection(operation: string, part = 1): { worker: string | null; workspace: string | null } {
    const row = this.db.prepare(`SELECT worker,workspace,assignments FROM voice_work
      LEFT JOIN project_selections USING(operation) WHERE operation=?`).get(operation);
    if (!row) throw new Error('Unknown or expired voice operation. Use the operation ID from the caller’s request.');
    const shared = { worker: row.worker as string | null, workspace: row.workspace as string | null };
    if (!row.assignments) return shared;
    const assignment = (JSON.parse(String(row.assignments)) as Assignment[])[part - 1];
    if (!assignment) throw new Error('The caller’s request has no assignment ' + part + '. Nothing was launched.');
    return { worker: assignment.worker ?? shared.worker, workspace: assignment.workspace ?? shared.workspace };
  }

  // Claims one launch before dispatch. Returns false for a replay of the same project. The live set and
  // limit are checked in the same transaction, so parallel launches cannot exceed the limit together.
  claimInitialLaunch({ operation, part, title, brief, model }: Launch, room?: Room) {
    const launch = launchId(operation, part);
    const fingerprint = createHash('sha256').update(JSON.stringify([brief, model ?? null])).digest('hex');
    return this.transaction(() => {
      const known = this.db.prepare('SELECT fingerprint FROM pack WHERE launch=?').get(launch);
      if (known) {
        if (known.fingerprint !== fingerprint) throw new Error('Part ' + part + ' of this request already started a different project. ' +
          'Nothing was launched. Use the next part number for another project.');
        return false;
      }
      // Old receipts predate the claim. Treat them as replays to preserve any caller-chosen title.
      if (part === 1 && !this.db.prepare('UPDATE project_selections SET attempted=1 WHERE operation=? AND attempted=0')
        .run(operation).changes) return false;
      if (room) {
        // A new agent can be missing from the roster for a moment. Count it as running.
        const running = this.pack().filter(agent => room.live.get(agent.session ?? '') ?? agent.created > Date.now() - 120000).length;
        if (running >= room.limit) throw new Error('Catbot already has ' + running + ' agents running, its limit. Nothing was launched. ' +
          'Tell the caller, and offer to give this work to an existing agent or wait for one to finish.');
      }
      this.db.prepare('INSERT INTO pack VALUES(?,?,?,?,NULL,?,?,?)').run(launch, operation, part, fingerprint, title, model ?? null, Date.now());
      this.db.exec('DELETE FROM pack WHERE rowid IN (SELECT rowid FROM pack ORDER BY created DESC,rowid DESC LIMIT -1 OFFSET 256)');
      return true;
    });
  }

  packSession(launch: string, session: string, title?: string) {
    this.db.prepare('UPDATE pack SET session=?,title=COALESCE(?,title) WHERE launch=?').run(session, title ?? null, launch);
  }

  // Agents Catbot started, newest first.
  pack() {
    return this.db.prepare('SELECT launch,session,title,model,created FROM pack ORDER BY created DESC,rowid DESC').all() as unknown as PackAgent[];
  }

  launches(operation: string) {
    return [operation, ...this.db.prepare('SELECT launch FROM pack WHERE operation=? AND part>1 ORDER BY part').all(operation)
      .map(row => String(row.launch))];
  }

  verifyTarget(operation: string, id: string, source: 'identified' | 'implicit') {
    const row = this.db.prepare('SELECT implicit_target FROM voice_work WHERE operation=?').get(operation);
    if (!row || (source === 'implicit' && row.implicit_target !== id)) {
      throw new Error('That request has no matching target from when the caller spoke. Ask which session they mean.');
    }
  }

  workReceipt(operation: string, id: string | null, title: string, model: string | null, status: string) {
    try {
      this.db.prepare("UPDATE voice_work SET kind='worker',session=?,title=?,model=?,status=?,note=NULL WHERE operation=?")
        .run(id, title, model, status, operation);
    } catch { console.warn('Could not display the work receipt.'); }
  }

  driverUpdate(operation: string, status: string, note?: string) {
    try {
      this.db.prepare("UPDATE voice_work SET status=?,note=COALESCE(?,note) WHERE operation=? AND kind='driver'")
        .run(status, note ?? null, operation);
    } catch { console.warn('Could not display the driver update.'); }
  }

  requestLaunchReceipt(operation: string) {
    this.db.prepare('INSERT INTO transcript_launches (operation) VALUES (?)').run(operation);
  }
  launchReceipt(operation: string) {
    return this.db.prepare('SELECT session,title FROM transcript_launches WHERE operation=?').get(operation) as
      { session: string | null; title: string | null } | undefined;
  }
  confirmLaunch(operation: string, id: string, title: string) {
    this.db.prepare('UPDATE transcript_launches SET session=?,title=? WHERE operation=? AND session IS NULL')
      .run(id, title, operation);
  }
  forgetLaunch(operation: string) {
    const forget = this.db.prepare('DELETE FROM transcript_launches WHERE operation=?');
    for (const launch of this.launches(operation)) forget.run(launch);
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (err) { this.db.exec('ROLLBACK'); throw err; }
  }
  private get policy() { return this.db.prepare('SELECT * FROM policy').get() as unknown as Policy; }
  private rows() { return this.db.prepare('SELECT * FROM watches WHERE enabled=1 ORDER BY title,id').all() as unknown as Watch[]; }
  active() { return Boolean(this.policy.all_sessions || this.db.prepare('SELECT 1 FROM watches WHERE enabled=1 LIMIT 1').get()); }
  context() {
    const policy = this.policy;
    const watching = this.db.prepare(`SELECT id,title,state FROM watches
      WHERE enabled=1 AND state <> 'not listed'
      UNION ALL SELECT id,title,state FROM watches WHERE enabled=1 AND state='not listed' AND id=?
      ORDER BY title,id`).all(policy.focus) as unknown as Pick<Snapshot,'id' | 'title' | 'state'>[];
    const recent = watching.some(row => row.id === policy.recent && row.state !== 'not listed') ? policy.recent : null;
    return { all: Boolean(policy.all_sessions), focus: policy.focus, recent, watching };
  }

  updateTitle(id: string, title: string) {
    this.db.prepare('UPDATE watches SET title=?,revision=hex(randomblob(16)) WHERE id=?').run(title,id);
  }

  configure(action: string, ids: string[], live: Snapshot[]) {
    this.transaction(() => {
      switch (action) {
        case 'stop':
          this.db.exec('DELETE FROM watches; UPDATE policy SET all_sessions=0,focus=NULL,recent=NULL,initialized=0');
          return;
        case 'all':
          this.db.exec('UPDATE policy SET all_sessions=1; DELETE FROM watches WHERE enabled=0');
          this.discover(live, true);
          return;
        case 'unfocus':
          this.db.exec('UPDATE policy SET focus=NULL,recent=NULL');
          return;
        case 'focus':
        case 'watch':
          if (!ids.length || (action === 'focus' && ids.length !== 1)) throw new Error('Select a specific session.');
          for (const id of ids) {
            const target = live.find(row => row.id === id);
            if (!target) throw new Error('That session is no longer open.');
            this.db.prepare(`INSERT INTO watches VALUES(?,?,?,?,1,hex(randomblob(16))) ON CONFLICT(id) DO UPDATE SET
              enabled=1,title=excluded.title,state=excluded.state,digest=excluded.digest,revision=hex(randomblob(16))`)
              .run(id,target.title,target.state,target.digest);
          }
          if (action === 'focus') this.db.prepare('UPDATE policy SET focus=?').run(ids[0]);
          return;
        case 'mute':
          if (!ids.length) throw new Error('Select a session to mute.');
          for (const id of ids) {
            if (!this.db.prepare('UPDATE watches SET enabled=0,revision=hex(randomblob(16)) WHERE id=?').run(id).changes)
              throw new Error('Unknown watch.');
            this.db.prepare('UPDATE policy SET focus=NULLIF(focus,?),recent=NULLIF(recent,?)').run(id,id);
          }
          return;
        default: throw new Error('Unknown watch command.');
      }
    });
  }

  private discover(live: Snapshot[], baseline: boolean) {
    const insert = this.db.prepare('INSERT OR IGNORE INTO watches VALUES(?,?,?,?,1,hex(randomblob(16)))');
    for (const s of live) insert.run(s.id,s.title,baseline ? s.state : 'new',s.digest);
    if (baseline) this.db.exec('UPDATE policy SET initialized=1');
  }

  changes(live: Snapshot[]): Change[] {
    return this.transaction(() => {
      const policy = this.policy;
      if (policy.all_sessions) this.discover(live, !policy.initialized);
      const byId = new Map(live.map(s => [s.id,s]));
      const pack = new Set(this.pack().map(agent => agent.session));
      const changes: Change[] = [];
      for (const before of this.rows()) {
        const after = byId.get(before.id) ?? { ...before, state: 'not listed' };
        if (before.state === after.state && before.digest === after.digest && before.title === after.title) continue;
        let notice: string | undefined;
        if (before.state !== after.state && (policy.focus === before.id || ['blocked','waiting','done'].includes(after.state))) {
          notice = after.title + ' is ' + after.state + '.';
          // Say what Catbot's own agent found or needs, not only that it stopped.
          if (pack.has(before.id) && policy.focus !== before.id && after.publicNote) notice += ' ' + after.publicNote;
        }
        if (policy.focus === before.id && after.digest && before.digest !== after.digest) {
          if (after.publicNote) notice = (notice ?? after.title + ' reports.') + ' ' + after.publicNote;
          else notice ??= after.title + ' has a new reply.';
        }
        changes.push({ before, after, notice });
      }
      return changes;
    });
  }

  acknowledge(changes: Change[], spoken = true) {
    this.transaction(() => {
      const update = this.db.prepare('UPDATE watches SET title=?,state=?,digest=?,revision=hex(randomblob(16)) WHERE id=? AND revision=? AND enabled=1');
      const announced: string[] = [];
      for (const {before,after,notice} of changes) {
        const saved = update.run(after.title,after.state,after.digest,after.id,before.revision);
        if (spoken && saved.changes && notice) announced.push(after.id);
      }
      if (announced.length) this.db.prepare('UPDATE policy SET recent=?').run(announced.length === 1 ? announced[0] : null);
    });
  }
}
