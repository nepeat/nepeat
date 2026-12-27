import { z } from 'zod';
import { isWholeId } from '../shared/codes.js';
import type { ManualLinks, Thing } from '../shared/types.js';
import { changeOnce, fail, type Actor } from './context.js';
import { getProduct, selectProducts } from './products.js';
import type { Queries } from './storage.js';
import { findThings, getThing } from './things.js';

const id = z.string().refine(isWholeId);
export const manualLink = z.union([
  z.strictObject({ manual: id, thing: id }),
  z.strictObject({ manual: id, product: z.number().int().positive() }),
]);

export function setManual(actor: Actor, link: z.output<typeof manualLink>, add: boolean) {
  return changeOnce(actor, ['manual', link, add], async ({ db }) => {
    const { manual } = link;
    if (add && !(await getThing(db, manual)).oneOffKind) throw fail(409, 'Choose a manual, paper or other one-off.');
    if ('thing' in link) {
      if (link.thing === manual) throw fail(400, 'A manual cannot belong to itself.');
      if (add) await getThing(db, link.thing);
      await db.run(add
        ? 'INSERT INTO thing_manuals (thing_id, manual_id) VALUES (?, ?) ON CONFLICT DO NOTHING'
        : 'DELETE FROM thing_manuals WHERE thing_id = ? AND manual_id = ?', link.thing, manual);
    } else {
      if (add) await getProduct(db, link.product);
      await db.run(add
        ? 'INSERT INTO product_manuals (product, manual_id) VALUES (?, ?) ON CONFLICT DO NOTHING'
        : 'DELETE FROM product_manuals WHERE product = ? AND manual_id = ?', link.product, manual);
    }
  });
}

export const productManuals = (db: Queries, product: number) =>
  findThings(db, 't.id IN (SELECT manual_id FROM product_manuals WHERE product = ?)', [product]);

export async function manualLinks(db: Queries, thing: Thing): Promise<ManualLinks> {
  const manuals = await findThings(db, 't.id IN (SELECT manual_id FROM thing_manuals WHERE thing_id = ?)', [thing.id]);
  const shared = thing.product ? await productManuals(db, thing.product.id) : [];
  const things = thing.oneOffKind
    ? await findThings(db, 't.id IN (SELECT thing_id FROM thing_manuals WHERE manual_id = ?)', [thing.id]) : [];
  const products = thing.oneOffKind
    ? await selectProducts(db, 'p.id IN (SELECT product FROM product_manuals WHERE manual_id = ?)', thing.id) : [];
  return {
    ...(manuals.length && { manuals }),
    ...(shared.length && { typeManuals: shared }),
    ...(things.length && { forThings: things }),
    ...(products.length && { forTypes: products }),
  };
}
