import type { z } from 'zod';
import { containsPieceLabel, isFnsku } from '../shared/amazon.js';
import type { productInput, thingPatch } from '../shared/inputs.js';
import { nameFromType, namesFromType } from '../shared/names.js';
import type { CountedProduct, FileInfo, Product, ProductDetail } from '../shared/types.js';
import { plainNumber } from '../shared/units.js';
import { changeOnce, fail, fingerprint, type Actor } from './context.js';
import { hiddenFieldsOf } from './edit-history.js';
import { incomingCodes } from './attributes.js';
import { canAddScans, detachScan, scanOf } from './scans3d.js';
import type { Database, Queries, SqlValue } from './storage.js';
import { typeHistory } from './subject-history.js';

type Input = z.output<typeof productInput>;
type Choice = NonNullable<z.output<typeof thingPatch>['product']>;

/** Texts in these lists are stored on one line, so a line break can separate them. */
export const splitLines = (text: string | null) => (text ? text.split('\n') : []);

export const PART_NUMBERS = `(SELECT string_agg(n.value, '\n' ORDER BY n.value) FROM part_numbers n WHERE n.product = p.id)`;

type ProductRow = Omit<CountedProduct, 'partNumbers'> & { part_numbers: string | null };

export async function selectProducts(db: Queries, where = '1 = 1', ...values: SqlValue[]): Promise<CountedProduct[]> {
  const rows = await db.all<ProductRow>(
    `SELECT p.id, p.name, p.model, COALESCE(v.name, '') AS vendor, ${PART_NUMBERS} AS part_numbers,
            (SELECT COUNT(*) FROM things t WHERE t.product = p.id AND t.removed_at IS NULL) AS things
     FROM products p LEFT JOIN vendors v ON v.id = p.vendor
     WHERE ${where}
     ORDER BY lower(COALESCE(v.name, '')), lower(p.name), p.id`,
    ...values,
  );
  return rows.map(({ part_numbers, ...row }) => ({ ...row, partNumbers: splitLines(part_numbers) }));
}

export const listProducts = (db: Queries) => selectProducts(db);

export const listVendors = async (db: Queries) =>
  (await db.all<{ name: string }>('SELECT name FROM vendors ORDER BY lower(name)')).map(({ name }) => name);

export async function getProduct(db: Queries, id: number, version?: string): Promise<ProductDetail> {
  const [product] = Number.isSafeInteger(id) ? await selectProducts(db, 'p.id = ?', id) : [];
  if (!product) throw fail(404, 'That type does not exist');
  const scan = await scanOf(db, id);
  const names = namesFromType(product);
  const named = product.things ? await db.all<NonNullable<ProductDetail['named']>[number]>(
    `SELECT name, COUNT(*) AS things FROM things WHERE ${followsType(names)} GROUP BY name ORDER BY name`,
    id, ...names,
  ) : [];
  const current = fingerprint([product.name, product.model, product.vendor, product.partNumbers, ...(scan ? [scan.id] : []), ...named]);
  if (version !== undefined && current !== version) throw fail(409, 'This type changed. Open it again to see the latest version.');
  return { ...product, named, version: current, ...(scan && { scan }) };
}

const followsType = (names: string[]) =>
  `product = ? AND type = 'asset' AND removed_at IS NULL AND name IN (${names.map(() => '?').join(', ')})`;

export async function getProductDetail(db: Queries, id: number): Promise<ProductDetail> {
  const product = await getProduct(db, id);
  const photo = await db.first<FileInfo>(
    `SELECT f.id, f.kind, f.name, f.content_type AS "contentType", f.size FROM files f JOIN things t ON t.id = f.thing_id
     WHERE t.product = ? AND t.removed_at IS NULL AND f.kind = 'photo' ORDER BY f.created_at, f.id LIMIT 1`,
    id,
  );
  return { ...product, ...(photo && { photo }), ...(await canAddScans(db) && { canAddScan: true }) };
}

/** Things whose name only said what the type said go on saying that. A name that someone typed stays. */
async function renameThings(actor: Actor<Queries>, before: Product, after: Product, kind: Database['kind']): Promise<void> {
  const { db, now, userId, assistant } = actor;
  const history = await typeHistory(actor, before, after);
  if (!history) return;
  if (before.vendor === after.vendor && before.name === after.name && before.model === after.model) return;
  const name = nameFromType(after);
  const names = namesFromType(before).filter((value) => value !== name);
  if (!names.length) return;
  const things = await db.all<{ id: string; name: string; fields: string | null }>(
    `SELECT t.id, t.name, (${hiddenFieldsOf(kind, 't.id')}) AS fields FROM things t WHERE ${followsType(names)} ORDER BY t.id`,
    after.id, ...names,
  );
  const groups = new Map<string, string[]>();
  for (const row of things) {
    actor.changedThings?.add(row.id);
    const previous: string[] = JSON.parse(row.fields ?? '[]');
    const hide = history.privateName || previous.includes('Name') || previous.includes('Type');
    const hidden = hide || history.mask(name, 'Name');
    const detail = JSON.stringify({
      viaType: true, changes: [{ field: 'Name', before: hide || history.mask(row.name, 'Name') ? 'Hidden' : row.name, after: hidden ? 'Hidden' : name }],
      ...(hidden && { hiddenFields: [...new Set([...previous, 'Name', 'Type'])] }),
    });
    if (!groups.has(detail)) groups.set(detail, []);
    groups.get(detail)!.push(row.id);
  }
  for (const [detail, ids] of groups) {
    await db.run(
      `INSERT INTO events (at, actor, assistant, type, thing_id, detail)
       SELECT ?, ?, ?, 'edited', id, ? FROM things WHERE id IN (${ids.map(() => '?').join(', ')}) ORDER BY id`,
      now, userId, assistant ?? null, detail, ...ids,
    );
  }
  await db.run(`UPDATE things SET name = ? WHERE ${followsType(names)}`, name, after.id, ...names);
}

async function vendorId(db: Queries, name: string, now: number): Promise<number | null> {
  if (!name) return null;
  const find = () => db.first<{ id: number }>('SELECT id FROM vendors WHERE lower(name) = ?', name.toLowerCase());
  const known = await find();
  if (known) return known.id;
  await db.run('INSERT INTO vendors (name, created_at) VALUES (?, ?)', name, now);
  return (await find())!.id;
}

async function addPartNumbers(db: Queries, product: number, partNumbers: string[]): Promise<void> {
  for (const value of partNumbers) {
    if (containsPieceLabel(value)) throw fail(409, 'Put the unit label in Other numbers of this unit, not on the type.');
    if (isFnsku(value)) throw fail(409, 'That is an Amazon stock label (FNSKU), not an ASIN.');
    await db.run(
      'INSERT INTO part_numbers (product, value, plain) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
      product,
      value,
      plainNumber(value),
    );
  }
}

/** Uses the product that has the same vendor, name and model, unless another one is wanted, or adds a new one. */
async function findOrAdd(db: Queries, input: Input, now: number) {
  const vendor = await vendorId(db, input.vendor, now);
  const known = await db.first<{ id: number }>(
    `SELECT id FROM products
     WHERE COALESCE(vendor, 0) = ? AND lower(name) = ? AND lower(model) = ? ORDER BY id`,
    vendor ?? 0,
    input.name.toLowerCase(),
    input.model.toLowerCase(),
  );
  if (known && !input.another) return { id: known.id, existing: true };
  const added = await db.first<{ id: number }>(
    'INSERT INTO products (vendor, name, model, created_at) VALUES (?, ?, ?, ?) RETURNING id',
    vendor,
    input.name,
    input.model,
    now,
  );
  return { id: added!.id, existing: false };
}

/** Runs inside the transaction that saves the thing, so a failure adds neither. */
export async function chooseProduct(actor: Actor<Queries>, choice: Choice, input?: z.output<typeof thingPatch>): Promise<number> {
  const { db, now } = actor;
  const { id, existing } = 'id' in choice ? { id: choice.id, existing: true } : await findOrAdd(db, choice, now);
  const before = existing ? await getProduct(db, id) : undefined;
  await addPartNumbers(db, id, choice.partNumbers);
  if (before && choice.partNumbers.length) {
    const codes = await incomingCodes(db, input?.attributes ?? []);
    await typeHistory(actor, before, (await selectProducts(db, 'p.id = ?', id))[0]!, { codes, login: input?.factoryLogin });
  }
  return id;
}

export async function createProduct(actor: Actor, input: Input): Promise<CountedProduct> {
  const id = await changeOnce(actor, ['product', input], (current) => chooseProduct(current, input));
  return getProduct(actor.db, id);
}

export async function updateProduct(actor: Actor, id: number, input: Input): Promise<CountedProduct> {
  await changeOnce(actor, ['edit product', id, input], async (current) => {
    const { db, now } = current;
    const before = await getProduct(db, id, input.version);
    if (input.partNumbers.length > Math.max(30, before.partNumbers.length)) throw fail(400, 'Keep at most 30 part numbers on this type.');
    const vendor = await vendorId(db, input.vendor, now);
    await db.run('UPDATE products SET vendor = ?, name = ?, model = ? WHERE id = ?', vendor, input.name, input.model, id);
    await db.run('DELETE FROM part_numbers WHERE product = ?', id);
    await addPartNumbers(db, id, input.partNumbers);
    const [after] = await selectProducts(db, 'p.id = ?', id);
    await renameThings(current, before, after!, actor.db.kind);
  });
  return getProduct(actor.db, id);
}

export async function removeProduct(actor: Actor, id: number, version?: string): Promise<{ id: string }[]> {
  let files: { id: string }[] = [];
  await changeOnce(actor, ['remove product', id, version], async (current) => {
    const { db } = current;
    const product = await getProduct(db, id, version);
    if (await db.first('SELECT 1 FROM things WHERE product = ? AND removed_at IS NULL', id)) {
      throw fail(409, `Something is still a ${product.name}`);
    }
    await db.run('UPDATE things SET product = NULL WHERE product = ?', id);
    files = await detachScan(db, id);
    await typeHistory(current, product);
    await db.run('DELETE FROM products WHERE id = ?', id);
  });
  return files;
}
