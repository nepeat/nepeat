import type { z } from 'zod';
import type { productInput, thingPatch } from '../shared/inputs.js';
import type { CountedProduct, Product } from '../shared/types.js';
import { plainNumber } from '../shared/units.js';
import { fail } from './context.js';
import type { Database, Queries, SqlValue } from './storage.js';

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

export async function getProduct(db: Queries, id: number): Promise<CountedProduct> {
  const [product] = Number.isSafeInteger(id) ? await selectProducts(db, 'p.id = ?', id) : [];
  if (!product) throw fail(404, 'That type does not exist');
  return product;
}

export async function findByPartNumbers(db: Queries, partNumbers: string[]): Promise<Product[]> {
  const keys = partNumbers.map(plainNumber).filter(Boolean);
  if (keys.length === 0) return [];
  const marks = keys.map(() => '?').join(', ');
  return selectProducts(db, `p.id IN (SELECT product FROM part_numbers WHERE plain IN (${marks}))`, ...keys);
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
    await db.run(
      'INSERT INTO part_numbers (product, value, plain) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
      product,
      value,
      plainNumber(value),
    );
  }
}

/** Uses the product that has the same vendor, name and model, or adds a new one. */
async function findOrAdd(db: Queries, input: Input, now: number): Promise<number> {
  const vendor = await vendorId(db, input.vendor, now);
  const find = () =>
    db.first<{ id: number }>(
      `SELECT id FROM products
       WHERE COALESCE(vendor, 0) = ? AND lower(name) = ? AND lower(model) = ? ORDER BY id`,
      vendor ?? 0,
      input.name.toLowerCase(),
      input.model.toLowerCase(),
    );
  const known = await find();
  if (known) return known.id;
  await db.run(
    'INSERT INTO products (vendor, name, model, created_at) VALUES (?, ?, ?, ?)',
    vendor,
    input.name,
    input.model,
    now,
  );
  return (await find())!.id;
}

/** Runs inside the transaction that saves the thing, so a failure adds neither. */
export async function chooseProduct(db: Queries, choice: Choice, now: number): Promise<number> {
  const id = 'id' in choice ? (await getProduct(db, choice.id)).id : await findOrAdd(db, choice, now);
  await addPartNumbers(db, id, choice.partNumbers);
  return id;
}

export const createProduct = (db: Database, input: Input, now: number): Promise<CountedProduct> =>
  db.transaction(async (db) => getProduct(db, await chooseProduct(db, input, now)));

export const updateProduct = (db: Database, id: number, input: Input, now: number): Promise<CountedProduct> =>
  db.transaction(async (db) => {
    await getProduct(db, id);
    const vendor = await vendorId(db, input.vendor, now);
    await db.run('UPDATE products SET vendor = ?, name = ?, model = ? WHERE id = ?', vendor, input.name, input.model, id);
    await db.run('DELETE FROM part_numbers WHERE product = ?', id);
    await addPartNumbers(db, id, input.partNumbers);
    return getProduct(db, id);
  });

export const removeProduct = (db: Database, id: number): Promise<void> =>
  db.transaction(async (db) => {
    const { name } = await getProduct(db, id);
    if (await db.first('SELECT 1 FROM things WHERE product = ? AND removed_at IS NULL', id)) {
      throw fail(409, `Something is still a ${name}`);
    }
    await db.run('UPDATE things SET product = NULL WHERE product = ?', id);
    await db.run('DELETE FROM products WHERE id = ?', id);
  });
