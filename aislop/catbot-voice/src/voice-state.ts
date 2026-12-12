import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { workers } from './project-models.js';
import { handoffSchema, type VoiceHandoff } from './voice-context.js';

function legacy(path: string) {
  try { return readFileSync(path, 'utf8').trim(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

type Role = 'user' | 'assistant';
interface Line { role: Role; text: string }
export interface CallMemory {
  history: Line[];
  record(role: Role, id: string, text: string, createdAt: number): void;
  forget(): void;
}

export function discordCallKey(guild: string, channel: string, session: string) {
  return createHash('sha256').update(JSON.stringify([guild, channel, session])).digest('hex');
}

export class VoiceState {
  private db: DatabaseSync;

  constructor(base: string, defaultModel: string, private logging = process.env.CATBOT_TRANSCRIPTS !== '0') {
    const file = base + '.voice.sqlite';
    closeSync(openSync(file, 'a', 0o600));
    this.db = new DatabaseSync(file);
    try {
      this.db.exec(`PRAGMA busy_timeout=5000;
        PRAGMA journal_mode=WAL;
        PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS driver (id INTEGER PRIMARY KEY CHECK(id=1), model TEXT NOT NULL, handoff TEXT);
        CREATE TABLE IF NOT EXISTS threads (model TEXT PRIMARY KEY, session TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS active_call (id INTEGER PRIMARY KEY CHECK(id=1), call_key TEXT NOT NULL, lease TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS dialogue (role TEXT NOT NULL, item TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE(role,item));`);
      this.transaction(() => {
        if (!this.db.prepare('SELECT 1 FROM driver').get()) {
          const raw = legacy(base + '.driver');
          const saved = raw?.startsWith('{') ? JSON.parse(raw) : { model: raw ?? defaultModel };
          if (typeof saved.model !== 'string') throw new Error('Invalid saved voice driver');
          this.saveDriver(saved.model, this.logging ? handoffSchema.optional().parse(saved.handoff) : undefined);
          for (const w of workers) {
            const id = legacy(base + (w.model === defaultModel ? '' : '.' + w.model) + '.thread');
            if (id !== undefined) {
              if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw new Error('Invalid legacy thread pointer');
              this.saveThread(w.model, id);
            }
          }
        }
        if (!this.logging) this.db.exec('UPDATE driver SET handoff=NULL; DELETE FROM dialogue; DELETE FROM active_call');
      });
      // SQLite now owns the selection and pending handoff, including on upgraded installs.
      rmSync(base + '.driver', { force: true });
    } catch (error) { this.db.close(); throw error; }
  }

  private transaction<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  driver() {
    const row = this.db.prepare('SELECT model,handoff FROM driver WHERE id=1').get()!;
    return { model: String(row.model), handoff: row.handoff ? handoffSchema.parse(JSON.parse(String(row.handoff))) : undefined };
  }

  saveDriver(model: string, handoff?: VoiceHandoff) {
    this.db.prepare('INSERT INTO driver VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET model=excluded.model,handoff=excluded.handoff')
      .run(model, this.logging && handoff ? JSON.stringify(handoff) : null);
  }

  thread(model: string) {
    return this.db.prepare('SELECT session FROM threads WHERE model=?').get(model)?.session as string | undefined;
  }

  saveThread(model: string, id: string) {
    this.db.prepare('INSERT INTO threads VALUES(?,?) ON CONFLICT(model) DO UPDATE SET session=excluded.session').run(model, id);
  }

  beginCall(key: string): CallMemory | undefined {
    if (!this.logging) return;
    const lease = randomUUID();
    const history = this.transaction(() => {
      const previous = this.db.prepare('SELECT call_key FROM active_call WHERE id=1').get();
      if (previous?.call_key !== key) this.db.exec('DELETE FROM dialogue');
      this.db.prepare('INSERT OR REPLACE INTO active_call VALUES(1,?,?)').run(key, lease);
      return this.db.prepare('SELECT role,text FROM dialogue ORDER BY at,rowid').all() as unknown as Line[];
    });
    const owns = () => this.db.isOpen && !!this.db.prepare('SELECT 1 FROM active_call WHERE lease=?').get(lease);
    return {
      history,
      record: (role, id, text, at) => {
        if (!text.trim() || !this.db.isOpen) return;
        this.transaction(() => {
          if (!owns()) return;
          this.db.prepare('INSERT OR IGNORE INTO dialogue VALUES(?,?,?,?)').run(role, id, text.trim().slice(0, 750), at);
          this.db.exec('DELETE FROM dialogue WHERE rowid IN (SELECT rowid FROM dialogue ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET 8)');
        });
      },
      forget: () => {
        if (this.db.isOpen) this.transaction(() => {
          if (owns()) this.db.exec('DELETE FROM dialogue; DELETE FROM active_call');
        });
      },
    };
  }

  close() { if (this.db.isOpen) this.db.close(); }
}
