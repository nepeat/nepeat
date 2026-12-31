import { formatMoney } from '../shared/money.js';
import { containsPairing, looksLikePairing } from '../shared/pairing.js';
import { productTitle } from '../shared/products.js';
import type { Thing } from '../shared/types.js';
import { readUbiquiti, serialToStore } from '../shared/units.js';
import { pairingChecker } from './attributes.js';
import type { Actor } from './context.js';
import { holdsLogin } from './factory-login.js';
import { recordEvent } from './history.js';
import type { Database, Queries } from './storage.js';

const details = (thing: Thing): Record<string, string> => ({
  Name: thing.name,
  Description: thing.description,
  Kind: thing.type,
  Type: thing.product ? productTitle(thing.product) : thing.oneOffKind ?? '',
  'Serial number': serialToStore(thing),
  'Other numbers': thing.identifiers.join(', '),
  'Asset tag': thing.assetTag,
  Barcode: thing.barcode,
  'Purchase date': thing.purchaseDate ?? '',
  Price: thing.priceCents === null ? '' : formatMoney(thing.priceCents, thing.currency),
  Seller: thing.seller,
  Portable: thing.portable ? 'Yes' : 'No',
  'Holds things': thing.holdsThings ? 'Yes' : 'No',
  Elevation: thing.elevation,
  'Bin look': thing.binLook ?? '',
  'Hide when empty': thing.hideWhenEmpty ? 'Yes' : 'No',
  'Shelf style': thing.look ?? '',
  Doors: thing.doors?.map(({ from, to }) => `${from}–${to}`).join(', ') ?? '',
  Food: thing.food ? 'Yes' : 'No',
  'Track lots': thing.lots ? 'Yes' : 'No',
});

export async function historyMask(db: Queries, removedCodes: string[], login: string[]) {
  const known = await pairingChecker(db, removedCodes);
  return (value: string, field: string) => {
    if (!value) return false;
    const tags = value.match(/(?:\d{4}[A-Z] ?)?[0-9A-F]{12}-[0-9A-Za-z]{6}|https:\/\/qr\.ui\.com\/[0-9A-F]{4}\/1\/[0-9A-Z]{21}/gi);
    return tags?.some((tag) => readUbiquiti(tag)?.setupCode) || known(value) || holdsLogin(value) ||
      login.some((secret) => secret && value.includes(secret)) || containsPairing(value) ||
      (field !== 'Serial number' && field !== 'Other numbers' && looksLikePairing(value));
  };
}

export const hiddenFieldsOf = (kind: Database['kind'], thing: string) => {
  const fields = `${kind === 'sqlite' ? 'detail' : 'detail::json'} ->> 'hiddenFields'`;
  return `SELECT ${fields} AS fields FROM events WHERE thing_id = ${thing} AND type = 'edited'
          AND ${fields} IS NOT NULL ORDER BY id DESC LIMIT 1`;
};

export async function recordEdits(actor: Actor<Queries>, before: Thing, after: Thing,
  { kind, removedCodes, login }: { kind: Database['kind']; removedCodes: string[]; login: string[] }) {
  const was = details(before);
  const now = details(after);
  const changes = Object.entries(now).flatMap(([field, value]) =>
    was[field] === value ? [] : [{ field, before: was[field]!, after: value }]);
  if (before.type === 'consumable' && after.type === 'consumable' && !before.estimate && !after.estimate && before.level !== after.level) {
    changes.push({ field: 'Stock', before: String(before.quantity ?? before.level), after: String(after.quantity ?? after.level) });
  }
  if (!changes.length && !removedCodes.length && !login.length) return;
  const mask = await historyMask(actor.db, removedCodes, login);
  const marker = await actor.db.first<{ fields: string }>(hiddenFieldsOf(kind, '?'), before.id);
  const previous: string[] = JSON.parse(marker?.fields ?? '[]');
  const hide = (value: string, field: string) => value && (previous.includes(field) || mask(value, field));
  const hiddenFields = Object.keys(now).filter((field) => hide(now[field]!, field));
  const mark = hiddenFields.length !== previous.length || hiddenFields.some((field) => !previous.includes(field));
  if (!changes.length && !mark) return;
  for (const change of changes) {
    if (hide(change.before, change.field)) change.before = 'Hidden';
    if (hide(change.after, change.field)) change.after = 'Hidden';
  }
  await recordEvent(actor, { type: 'edited', thing: before.id, detail: {
    ...(changes.length && { changes }), ...(mark && { hiddenFields }),
  } });
}
