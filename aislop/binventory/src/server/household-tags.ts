import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { tagName } from '../shared/inputs.js';
import type { EventDetail, HouseholdTag } from '../shared/types.js';
import { changeOnce, fail, type Actor } from './context.js';
import { visible } from './empty-bins.js';
import { recordEvent } from './history.js';
import type { Queries } from './storage.js';

export const manageTag = z.union([
  z.strictObject({ name: tagName, rename: tagName }),
  z.strictObject({ name: tagName, remove: z.literal(true) }),
]);

export const listTags = (db: Queries) => db.all<HouseholdTag>(
  `SELECT h.id, h.name, COUNT(t.id) AS count FROM household_tags h
   LEFT JOIN thing_tags x ON x.tag_id = h.id LEFT JOIN things t ON t.id = x.thing_id AND t.removed_at IS NULL AND ${visible('t')}
   GROUP BY h.id, h.name, h.name_key ORDER BY h.name_key`,
);

const byName = (db: Queries, name: string) => db.first<{ id: string; name: string }>(
  'SELECT id, name FROM household_tags WHERE name_key = ?', name.toLowerCase(),
);

async function createTag(db: Queries, name: string) {
  const id = randomUUID();
  await db.run('INSERT INTO household_tags (id, name, name_key) VALUES (?, ?, ?)', id, name, name.toLowerCase());
  return { id, name };
}

const changed = () => fail(409, 'Tags changed. Open this again to see the latest tags.');

export async function editTags(actor: Actor<Queries>, thing: string, add: string[] = [], remove: string[] = [], restores?: number) {
  const { db } = actor;
  const removed: string[] = [];
  const added: string[] = [];
  const dropping = new Set(remove.map((name) => name.toLowerCase()));
  for (const name of add) {
    if (dropping.has(name.toLowerCase())) throw fail(400, 'Cannot add and remove the same tag.');
    const tag = await byName(db, name);
    if (restores && tag?.name !== name) throw changed();
    const { id, name: spelling } = tag ?? await createTag(db, name);
    if (await db.first('INSERT INTO thing_tags (thing_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING tag_id', thing, id)) {
      added.push(spelling);
    }
  }
  for (const name of dropping) {
    const tag = await byName(db, name);
    if (tag && await db.first('DELETE FROM thing_tags WHERE thing_id = ? AND tag_id = ? RETURNING tag_id', thing, tag.id)) {
      removed.push(tag.name);
    }
  }
  if (added.length || removed.length) await recordEvent(actor, {
    type: 'edited', thing, detail: { tagChange: { added, removed, ...(restores && { undone: true }) } }, ...(restores && { restores }),
  });
}

const members = (db: Queries, id: string) => db.all<{ thing: string }>(
  `SELECT x.thing_id AS thing FROM thing_tags x JOIN things t ON t.id = x.thing_id
   WHERE x.tag_id = ? AND t.removed_at IS NULL ORDER BY x.thing_id`, id,
);

async function rename(db: Queries, id: string, name: string) {
  const other = await byName(db, name);
  if (other && other.id !== id) throw fail(409, 'A tag with that name already exists.');
  await db.run('UPDATE household_tags SET name = ?, name_key = ? WHERE id = ?', name, name.toLowerCase(), id);
}

export function changeHouseholdTag(actor: Actor, id: string, input: z.output<typeof manageTag>) {
  return changeOnce(actor, ['household tag', id, input], async (current) => {
    const { db } = current;
    const tag = await byName(db, input.name);
    if (!tag || tag.id !== id || tag.name !== input.name) throw changed();
    const things = await members(db, id);
    const added: string[] = [];
    if ('rename' in input) {
      if (tag.name === input.rename) return;
      await rename(db, id, input.rename);
      added.push(input.rename);
    } else {
      await db.run('DELETE FROM household_tags WHERE id = ?', id);
    }
    const detail = { tagBatch: randomUUID(), tagChange: { added, removed: [tag.name], household: true } };
    for (const { thing } of things) await recordEvent(current, { type: 'edited', thing, detail });
  });
}

export function undoTags(actor: Actor, thing: string, undo: number) {
  return changeOnce(actor, ['undo tags', thing, undo], async (current) => {
    const { db } = current;
    const last = await db.first<{ id: number; detail: string }>(
      'SELECT id, detail FROM events WHERE thing_id = ? ORDER BY id DESC LIMIT 1', thing,
    );
    if (last?.id !== undo) throw changed();
    const { tagChange, tagBatch } = JSON.parse(last.detail) as EventDetail;
    if (!tagChange || tagChange.undone) throw changed();
    const { added, removed } = tagChange;
    if (!tagBatch) return editTags(current, thing, removed, added, undo);
    const group = await db.all<{ thing: string; id: number; latest: number }>(
      `SELECT e.thing_id AS thing, e.id, (SELECT MAX(id) FROM events WHERE thing_id = e.thing_id) AS latest
       FROM events e WHERE e.detail = ? ORDER BY e.thing_id`, last.detail,
    );
    if (group.some(({ id, latest }) => id !== latest)) throw changed();
    const original = removed[0]!;
    if (added.length) {
      const tag = await byName(db, added[0]!);
      if (!tag || tag.name !== added[0] || (await members(db, tag.id)).length !== group.length) throw changed();
      await rename(db, tag.id, original);
    } else {
      if (await byName(db, original)) throw changed();
      const tag = await createTag(db, original);
      for (const row of group) await db.run('INSERT INTO thing_tags (thing_id, tag_id) VALUES (?, ?)', row.thing, tag.id);
    }
    for (const row of group) await recordEvent(current, {
      type: 'edited', thing: row.thing, restores: row.id, detail: { tagChange: { added: removed, removed: added, undone: true } },
    });
  });
}
