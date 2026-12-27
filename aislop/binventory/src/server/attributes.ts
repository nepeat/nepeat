import { z } from 'zod';
import { SCANNED, type Attribute, type AttributeEdit, type AttributeValue, type NewAttributeEdit } from '../shared/attributes.js';
import { labelKey } from '../shared/kinds.js';
import { isPlaceType, type Thing } from '../shared/types.js';
import { change, changeOnce, fail, type Actor } from './context.js';
import { recordEvent } from './history.js';
import type { Database, Queries } from './storage.js';

const COUNTED = `SELECT a.id, a.name, a.type, COUNT(t.id) AS things
  FROM attributes a LEFT JOIN thing_attributes v ON v.attribute_id = a.id
  LEFT JOIN things t ON t.id = v.thing_id AND t.removed_at IS NULL`;

export const listAttributes = (db: Queries) =>
  db.all<Attribute>(`${COUNTED} GROUP BY a.id ORDER BY lower(a.name), a.id`);

async function getAttribute(db: Queries, id: number): Promise<Attribute> {
  const attribute = Number.isSafeInteger(id) && (await db.first<Attribute>(`${COUNTED} WHERE a.id = ? GROUP BY a.id`, id));
  if (!attribute) throw fail(404, 'That attribute does not exist.');
  return attribute;
}

async function customAttribute(db: Queries, id: number) {
  if (id === SCANNED) throw fail(409, 'Scanned cannot be renamed or deleted.');
  return getAttribute(db, id);
}

async function freeName(db: Queries, name: string, id = 0) {
  const key = labelKey(name);
  if (!key) throw fail(400, 'Name is required.');
  if (await db.first('SELECT 1 FROM attributes WHERE name_key = ? AND id <> ?', key, id)) {
    throw fail(409, 'There is already an attribute with that name.');
  }
  return key;
}

async function addDefinition(db: Queries, input: Pick<Attribute, 'name' | 'type'>) {
  const added = await db.first<{ id: number }>(
    'INSERT INTO attributes (name, name_key, type) VALUES (?, ?, ?) RETURNING id',
    input.name, await freeName(db, input.name), input.type,
  );
  return added!.id;
}

export async function createAttribute(actor: Actor, input: Pick<Attribute, 'name' | 'type'>) {
  const id = await changeOnce(actor, ['attribute', input], ({ db }) => addDefinition(db, input));
  return getAttribute(actor.db, id);
}

export const renameAttribute = (db: Database, id: number, name: string) =>
  db.transaction(async (db) => {
    const current = await customAttribute(db, id);
    await db.run('UPDATE attributes SET name = ?, name_key = ? WHERE id = ?', name, await freeName(db, name, id), id);
    return { ...current, name };
  });

export const removeAttribute = (actor: Actor, id: number, expected: number) =>
  change(actor, async ({ db, now, userId }) => {
    const { name, type, things } = await customAttribute(db, id);
    if (things !== expected) throw fail(409, 'The number of things with this attribute changed. Check it before deleting it.');
    await db.run(
      `INSERT INTO events (at, actor, type, thing_id, detail)
       SELECT ?, ?, 'attribute', t.id, ? FROM thing_attributes v JOIN things t ON t.id = v.thing_id
       WHERE v.attribute_id = ? AND t.removed_at IS NULL`,
      now, userId, JSON.stringify({ attribute: { id, name, type, value: null } }), id,
    );
    await db.run('DELETE FROM attributes WHERE id = ?', id);
  });

type Item = Pick<Thing, 'id' | 'type'>;

export async function thingAttributes(db: Queries, thing: Item): Promise<AttributeValue[]> {
  if (isPlaceType(thing.type)) return [];
  return db.all<AttributeValue>(
    `SELECT a.id, a.name, a.type, v.value FROM attributes a JOIN thing_attributes v ON v.attribute_id = a.id
     WHERE v.thing_id = ? ORDER BY lower(a.name), a.id`,
    thing.id,
  );
}

export const validAttribute = {
  boolean: z.enum(['true', 'false']),
  text: z.string(),
  number: z.string().regex(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i).refine((value) => Number.isFinite(Number(value))),
  date: z.iso.date(),
};

export async function saveAttributes(actor: Actor<Queries>, thing: Item, changes: (AttributeEdit | NewAttributeEdit)[]) {
  if (!changes.length) return;
  if (isPlaceType(thing.type)) throw fail(400, 'Only an asset or a consumable can have attributes.');
  const { db } = actor;
  const edits: AttributeEdit[] = [];
  for (const edit of changes) {
    if ('id' in edit) {
      edits.push(edit);
      continue;
    }
    const existing = await db.first<Pick<Attribute, 'id' | 'type'>>('SELECT id, type FROM attributes WHERE name_key = ?', labelKey(edit.name));
    if (existing && (existing.id === SCANNED || existing.type !== edit.type)) throw fail(409, `Check the definition of ${edit.name} before saving.`);
    edits.push({ id: existing?.id ?? await addDefinition(db, edit), value: edit.value });
  }
  if (new Set(edits.map(({ id }) => id)).size !== edits.length) throw fail(400, 'Give each attribute only once');
  const rows = await db.all<Omit<Attribute, 'things'> & { value: string | null }>(
    `SELECT a.id, a.name, a.type, v.value FROM attributes a
     LEFT JOIN thing_attributes v ON v.attribute_id = a.id AND v.thing_id = ?
     WHERE a.id IN (${edits.map(() => '?').join(', ')})`,
    thing.id, ...edits.map(({ id }) => id),
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const { id, value } of edits) {
    const current = byId.get(id);
    if (!current) throw fail(409, 'An attribute was deleted. Open this again to see the latest version.');
    if (current.value === value) continue;
    if (value === null) {
      await db.run('DELETE FROM thing_attributes WHERE thing_id = ? AND attribute_id = ?', thing.id, id);
    } else {
      if (!validAttribute[current.type].safeParse(value).success) throw fail(400, `Invalid value for ${current.name}.`);
      await db.run(
        `INSERT INTO thing_attributes (thing_id, attribute_id, value) VALUES (?, ?, ?)
         ON CONFLICT (thing_id, attribute_id) DO UPDATE SET value = excluded.value`,
        thing.id, id, value,
      );
    }
    await recordEvent(actor, { type: 'attribute', thing: thing.id, detail: { attribute: { ...current, value } } });
  }
}
