import { z } from 'zod';
import { clearAsin, containsPieceLabel, isFnsku } from '../shared/amazon.js';
import { SCANNED, type Attribute, type AttributeEdit, type AttributeValue, type NewAttributeEdit } from '../shared/attributes.js';
import { labelKey } from '../shared/kinds.js';
import { PAIRING_NAMES, PRIVATE_FIELDS, pairingHint, pairingName, readPairing } from '../shared/pairing.js';
import { readUbiquiti } from '../shared/units.js';
import { isPlaceType, type Thing } from '../shared/types.js';
import { change, changeOnce, fail, type Actor } from './context.js';
import { recordEvent } from './history.js';
import { mayWrite } from './households.js';
import type { Queries } from './storage.js';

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
  const field = await getAttribute(db, id);
  if (id === SCANNED || pairingName(field.name)) throw fail(409, `${field.name} cannot be renamed or deleted.`);
  return field;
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
  if (pairingName(input.name) && input.type !== 'text') throw fail(409, 'Pairing codes must be text.');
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

export async function renameAttribute(actor: Actor, id: number, name: string) {
  await changeOnce(actor, ['rename attribute', id, name], async ({ db }) => {
    await customAttribute(db, id);
    if (pairingName(name)) throw fail(409, 'That name is reserved for a pairing code.');
    await db.run('UPDATE attributes SET name = ?, name_key = ? WHERE id = ?', name, await freeName(db, name, id), id);
  });
  return getAttribute(actor.db, id);
}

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

export const PAIRING_KEYS = PAIRING_NAMES.map((name) => `'${name.toLowerCase()}'`).join(', ');
export const PRIVATE_KEYS = PRIVATE_FIELDS.map((name) => `'${name.toLowerCase()}'`).join(', ');

export async function pairingMatches(db: Queries, raw: string, field?: ReturnType<typeof pairingName>) {
  const value = raw.trim();
  const wanted = await readPairing(value, field);
  const rows = await db.all<{ id: string; value: string }>(
    `SELECT t.id, v.value FROM attributes a JOIN thing_attributes v ON v.attribute_id = a.id
     JOIN things t ON t.id = v.thing_id
     WHERE t.removed_at IS NULL AND a.name_key IN (${field ? PRIVATE_KEYS : PAIRING_KEYS}) AND (v.value = ? OR a.name_key = ?)
     ORDER BY t.id`, value, wanted?.name.toLowerCase() ?? '',
  );
  const matches = new Set<string>();
  for (const row of rows) {
    if (row.value === value || (wanted && (await readPairing(row.value, field))?.number === wanted.number)) matches.add(row.id);
  }
  return [...matches];
}

export async function pairingChecker(db: Queries, removed: string[] = []) {
  const saved = await db.all<{ value: string }>(
    `SELECT v.value FROM thing_attributes v JOIN attributes a ON a.id = v.attribute_id
     WHERE a.name_key IN (${PRIVATE_KEYS}) ORDER BY v.thing_id, a.id`,
  );
  return matchesPairing([...saved.map(({ value }) => value), ...removed]);
}

export function matchesPairing(values: string[]) {
  const normalize = (text: string) => text.toLowerCase().replace(/[-:\s]/g, '');
  const keys = values.map((value) => normalize(readUbiquiti(value)?.setupCode ?? value));
  return (value: string) => {
    const text = normalize(value);
    return keys.some((key) => text === key || (key.length >= 5 && text.includes(key)));
  };
}

export async function incomingCodes(db: Queries, changes: (AttributeEdit | NewAttributeEdit)[]) {
  const ids = changes.flatMap((change) => 'id' in change ? [change.id] : []);
  const fields = ids.length ? await db.all<{ id: number }>(
    `SELECT id FROM attributes WHERE name_key IN (${PRIVATE_KEYS}) AND id IN (${ids.map(() => '?').join(', ')}) ORDER BY id`, ...ids,
  ) : [];
  return changes.flatMap((edit) => edit.value && ('id' in edit ? fields.some(({ id }) => id === edit.id) : pairingName(edit.name)) ? [edit.value] : []);
}

export const privatePairing = async (db: Queries, texts: string[]) => texts.length > 0 && texts.some(await pairingChecker(db));

export async function thingAttributes(db: Queries, thing: Item): Promise<AttributeValue[]> {
  if (isPlaceType(thing.type)) return [];
  const values = await db.all<AttributeValue>(
    `SELECT a.id, a.name, a.type, v.value FROM attributes a JOIN thing_attributes v ON v.attribute_id = a.id
     WHERE v.thing_id = ? ORDER BY lower(a.name), a.id`,
    thing.id,
  );
  // With a pairing code anybody nearby can take the device over.
  return mayWrite() ? values : values.filter(({ name }) => !pairingName(name));
}

export const validAttribute = {
  boolean: z.enum(['true', 'false']),
  text: z.string(),
  number: z.string().regex(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i).refine((value) => Number.isFinite(Number(value))),
  date: z.iso.date(),
};

export async function saveAttributes(actor: Actor<Queries>, thing: Item, changes: (AttributeEdit | NewAttributeEdit)[]) {
  const removedCodes: string[] = [];
  if (!changes.length) return removedCodes;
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
    edits.push({ id: existing?.id ?? await addDefinition(db, edit), value: edit.value, keepAnyway: edit.keepAnyway });
  }
  if (new Set(edits.map(({ id }) => id)).size !== edits.length) throw fail(400, 'Give each attribute only once');
  const rows = await db.all<Omit<Attribute, 'things'> & { value: string | null }>(
    `SELECT a.id, a.name, a.type, v.value FROM attributes a
     LEFT JOIN thing_attributes v ON v.attribute_id = a.id AND v.thing_id = ?
     WHERE a.id IN (${edits.map(() => '?').join(', ')})`,
    thing.id, ...edits.map(({ id }) => id),
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  const warnings: string[] = [];
  for (const { id, value: raw, keepAnyway } of edits) {
    const current = byId.get(id);
    if (!current) throw fail(409, 'An attribute was deleted. Open this again to see the latest version.');
    const barcode = raw !== null && labelKey(current.name) === 'barcode';
    if (barcode && (containsPieceLabel(raw) || isFnsku(raw))) throw fail(409, 'Use a product barcode or ASIN.');
    const value = barcode ? clearAsin(raw) ?? raw : raw;
    if (current.value === value) continue;
    const pairing = pairingName(current.name);
    if (pairing && current.value) removedCodes.push(current.value);
    if (value === null) {
      await db.run('DELETE FROM thing_attributes WHERE thing_id = ? AND attribute_id = ?', thing.id, id);
    } else {
      if (!validAttribute[current.type].safeParse(value).success) throw fail(400, `Invalid value for ${current.name}.`);
      if (pairing && !keepAnyway) {
        if ((await readPairing(value, pairing))?.name !== pairing) warnings.push(`${pairing} did not pass the check. ${pairingHint[pairing]}`);
        if ((await pairingMatches(db, value, pairing)).some((other) => other !== thing.id)) warnings.push(`Another thing already has this ${pairing}.`);
      }
      await db.run(
        `INSERT INTO thing_attributes (thing_id, attribute_id, value) VALUES (?, ?, ?)
         ON CONFLICT (thing_id, attribute_id) DO UPDATE SET value = excluded.value`,
        thing.id, id, value,
      );
    }
    await recordEvent(actor, { type: 'attribute', thing: thing.id, detail: { attribute: { ...current, value: pairing && value ? '' : value } } });
  }
  if (warnings.length) throw fail(422, warnings.join(' '));
  return removedCodes;
}
