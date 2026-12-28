import type { ManualLink, ManualLinks } from '../shared/manuals.js';
import type { Thing } from '../shared/types.js';
import { changeOnce, fail, type Actor } from './context.js';
import { getProduct, selectProducts } from './products.js';
import type { Queries } from './storage.js';
import { findThings, getThing } from './things.js';

export const manualsOfType = (db: Queries, product: number) =>
  findThings(db, 't.id IN (SELECT manual_id FROM manual_products WHERE product = ?)', [product]);

export async function manualLinks(db: Queries, thing: Thing): Promise<ManualLinks> {
  const links: ManualLinks = {};
  const manuals = await findThings(db, 't.id IN (SELECT manual_id FROM manual_things WHERE thing_id = ?)', [thing.id]);
  if (manuals.length) links.manuals = manuals;
  if (thing.product) {
    const inherited = await manualsOfType(db, thing.product.id);
    if (inherited.length) links.typeManuals = inherited;
  }
  if (thing.oneOffKind) {
    const products = await selectProducts(db, 'p.id IN (SELECT product FROM manual_products WHERE manual_id = ?)', thing.id);
    const things = await findThings(db, 't.id IN (SELECT thing_id FROM manual_things WHERE manual_id = ?)', [thing.id]);
    if (products.length || things.length) links.belongsTo = { products, things };
  }
  return links;
}

export const setManualLink = (actor: Actor, { manual, target, linked }: ManualLink) =>
  changeOnce(actor, ['manual', manual, target, linked], async ({ db }) => {
    if (!(await getThing(db, manual)).oneOffKind) throw fail(409, 'Only a one-off can be linked as a manual.');
    if ('product' in target) {
      await getProduct(db, target.product);
      await db.run(linked
        ? 'INSERT INTO manual_products (manual_id, product) VALUES (?, ?) ON CONFLICT DO NOTHING'
        : 'DELETE FROM manual_products WHERE manual_id = ? AND product = ?', manual, target.product);
    } else {
      if (target.thing === manual) throw fail(409, 'A manual cannot belong to itself.');
      await getThing(db, target.thing);
      await db.run(linked
        ? 'INSERT INTO manual_things (manual_id, thing_id) VALUES (?, ?) ON CONFLICT DO NOTHING'
        : 'DELETE FROM manual_things WHERE manual_id = ? AND thing_id = ?', manual, target.thing);
    }
  });
