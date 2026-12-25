import type { z } from 'zod';
import type { LabelFinding, LabelReader } from '../shared/labels.js';
import { MAX_SCRIPTS, readFindings, type Script, type ScriptCode, type scriptInput } from '../shared/scripts.js';
import { fail } from './context.js';
import type { ScriptRunner } from './script-runner.js';
import type { Database, Queries } from './storage.js';

type ScriptRow = Omit<Script, 'enabled'> & { enabled: number };
type NewScript = z.output<typeof scriptInput>;

const COLUMNS = 'id, name, source, sample, enabled';
const toScript = (row: ScriptRow): Script => ({ ...row, enabled: row.enabled === 1 });
const missing = () => fail(404, 'That script no longer exists');

export async function listScripts(db: Queries): Promise<Script[]> {
  const rows = await db.all<ScriptRow>(`SELECT ${COLUMNS} FROM scripts ORDER BY lower(name), id`);
  return rows.map(toScript);
}

export async function getScript(db: Queries, id: number): Promise<Script> {
  const row = await db.first<ScriptRow>(`SELECT ${COLUMNS} FROM scripts WHERE id = ?`, id);
  if (!row) throw missing();
  return toScript(row);
}

async function requireFreeName(db: Queries, name: string, ownId = 0): Promise<void> {
  const taken = await db.first('SELECT 1 FROM scripts WHERE lower(name) = lower(?) AND id <> ?', name, ownId);
  if (taken) throw fail(409, `There is already a script called ${name}`);
}

export function createScript(db: Database, { name, source, sample, enabled }: NewScript): Promise<Script> {
  return db.transaction(async (db) => {
    await requireFreeName(db, name);
    const { total } = (await db.first<{ total: number }>('SELECT COUNT(*) AS total FROM scripts'))!;
    if (total >= MAX_SCRIPTS) throw fail(409, `There can be at most ${MAX_SCRIPTS} scripts`);
    const row = await db.first<ScriptRow>(
      `INSERT INTO scripts (name, source, sample, enabled) VALUES (?, ?, ?, ?) RETURNING ${COLUMNS}`,
      name,
      source,
      sample,
      Number(enabled),
    );
    return toScript(row!);
  });
}

export function updateScript(db: Database, id: number, { name, source, sample, enabled }: NewScript): Promise<Script> {
  return db.transaction(async (db) => {
    await requireFreeName(db, name, id);
    const row = await db.first<ScriptRow>(
      `UPDATE scripts SET name = ?, source = ?, sample = ?, enabled = ? WHERE id = ? RETURNING ${COLUMNS}`,
      name,
      source,
      sample,
      Number(enabled),
      id,
    );
    if (!row) throw missing();
    return toScript(row);
  });
}

export const removeScript = (db: Queries, id: number) => db.run('DELETE FROM scripts WHERE id = ?', id);

/** Rejects with a message for the author of the script. */
export async function runScript(runner: ScriptRunner, source: string, codes: ScriptCode[]): Promise<LabelFinding[]> {
  const plain = codes.map(({ text, format }) => ({ text, format }));
  const outcome = await runner.run({ source, codes: plain });
  if (!outcome.ok) throw new Error(outcome.error);
  return readFindings(outcome.value, plain);
}

export async function scriptReaders(db: Queries, runner: ScriptRunner): Promise<LabelReader[]> {
  const scripts = await listScripts(db);
  return scripts
    .filter((script) => script.enabled)
    .map(({ id, name, source }) => ({
      id: `script-${id}`,
      name: `Your script ${name}`,
      read: (codes) => runScript(runner, source, codes),
    }));
}
