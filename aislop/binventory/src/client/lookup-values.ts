import { asin, containsPieceLabel, retailKey } from '../shared/amazon.js';
import { SCANNED } from '../shared/attributes.js';
import type { LookupFact, LookupOffer, LookupResult } from '../shared/lookup.js';
import { describeProduct } from '../shared/products.js';
import type { Offer } from '../shared/tree.js';
import type { Product } from '../shared/types.js';
import { plainNumber } from '../shared/units.js';
import { ATTRIBUTE_TYPES, type DraftAttribute, type useAttributes } from './attributes.js';
import { decideLine } from './lines.js';
import type { Draft } from './thing-draft.js';
import type { NewProduct } from './product-fields.js';
import type { Decision } from './ui.js';

interface ItemTarget {
  draft: Draft;
  offers: readonly Offer[];
  extra: Pick<ReturnType<typeof useAttributes>, 'apply' | 'fields' | 'definitions'>;
  onApply: (changes: Partial<Draft>) => void;
}

interface TypeTarget {
  draft: NewProduct;
  onApply: (changes: Partial<NewProduct>) => void;
  onUse?: (product: Product) => void;
  action?: string;
}

export type LookupTarget = ItemTarget | TypeTarget;

interface Choice {
  key: string;
  slot: string;
  label: string;
  value: string;
  note: string;
  warning?: string;
  change?: Partial<Draft>;
  attribute?: DraftAttribute;
  number?: string;
  product?: Product;
}

const kinds = { asset: 'Asset', consumable: 'Consumable', food: 'Food', 'one-off': 'One-off' };
const labels = { typeName: 'Product', name: 'Name', vendor: 'Vendor', model: 'Model', barcode: 'Barcode', oneOffKind: 'Kind' };
const sourceOf = ({ preferred, sources }: LookupOffer) => [preferred && 'Recommended', ...sources].filter(Boolean).join(' · ');
const keyOf = (slot: string, value: string) => JSON.stringify([slot, value]);
const instead = (current: string | undefined, value: string) =>
  current && current !== value ? `Replaces “${current}”.` : undefined;

function attributeFor(fact: LookupFact) {
  switch (fact.field) {
    case 'attribute': return fact.attribute;
    case 'packSize': return { name: 'Pack size', type: 'text' as const, id: fact.attribute?.id };
    case 'vendor': return { name: 'Vendor', type: 'text' as const };
    case 'barcode': return { name: 'Barcode', type: 'text' as const };
  }
}

function attributeChoice({ definitions, fields }: ItemTarget['extra'], offer: LookupOffer): Choice | undefined {
  const proposed = attributeFor(offer);
  if (!proposed) return;
  const matches = (field: DraftAttribute | typeof proposed) =>
    field.name.toLowerCase() === proposed.name.toLowerCase() || (proposed.id !== undefined && field.id === proposed.id);
  const current = fields.find(matches);
  const { id, name, type } = current ?? definitions.find(matches) ?? proposed;
  if (id === SCANNED || type !== proposed.type) return;
  const slot = `attribute:${name.toLowerCase()}`;
  const display = (value: string) => type === 'boolean' ? value === 'true' ? 'Yes' : 'No' : value;
  const value = display(offer.value);
  const creating = id === undefined && !current;
  return {
    key: keyOf(slot, offer.value), slot, value, label: creating ? `Create ${name}` : name,
    note: [sourceOf(offer), creating && `New attribute on save (${ATTRIBUTE_TYPES[type]})`].filter(Boolean).join(' · '),
    warning: instead(current && display(current.value), value),
    attribute: { id, name, type, value: offer.value },
  };
}

export function lookupValues(target: LookupTarget, result: LookupResult, decisions: Record<string, Decision>) {
  const item = 'extra' in target ? target : null;
  const questions: Choice[] = [];
  const chosen = (choice: Choice) => decisions[choice.key] === 'yes';
  let kind = item?.draft.offer;
  if (item) {
    for (const offer of result.offers) {
      if (offer.field !== 'kind') continue;
      const next = item.offers.find((value) => value === offer.value);
      if (!next || next === item.draft.offer || !(next in kinds)) continue;
      const value = kinds[next as keyof typeof kinds];
      const key = keyOf('kind', next);
      questions.push({ key, slot: 'kind', label: 'Add as', value, note: sourceOf(offer), change: { offer: next } });
      if (decisions[key] === 'yes') kind = next;
    }
  }
  const hasType = !item || kind === 'asset';
  const existing = hasType && item?.draft.product;
  if (hasType && ('extra' in target || target.onUse)) {
    for (const product of result.products ?? []) {
      if (existing && existing.id === product.id) continue;
      const value = describeProduct(product);
      const { typeName, vendor, model, partNumbers } = target.draft;
      const warning = existing ? instead(describeProduct(existing), value) :
        typeName || vendor || model || partNumbers ? 'Uses this type instead of the type details you entered.' : undefined;
      questions.push({
        key: keyOf('product', String(product.id)), slot: 'product', value, label: 'Existing type',
        note: 'Inventory', product, warning,
      });
    }
  }
  const selected = questions.find((question) => question.product && chosen(question))?.product;
  const shared = item && (selected || existing);
  for (const offer of result.offers) {
    const { field, value } = offer;
    const note = sourceOf(offer);
    if (field === 'kind' || (!item && selected) || containsPieceLabel(value)) continue;
    if (item && (field === 'attribute' || field === 'packSize' || (!hasType && field === 'vendor') || (kind === 'one-off' && field === 'barcode'))) {
      const question = attributeChoice(item.extra, offer);
      if (question) questions.push(question);
      continue;
    }
    if (shared || field === 'attribute' || field === 'packSize') continue;
    if (field === 'partNumber' || (field === 'barcode' && hasType)) {
      if (!hasType) continue;
      const slot = `number:${plainNumber(retailKey(value))}`;
      const label = asin(value)?.startsWith('B0') ? 'ASIN' : field === 'barcode' ? 'Barcode' : '';
      questions.push({
        key: keyOf(slot, value), slot, label: label ? `${label} · saves in Part numbers` : 'Part number',
        value, note, number: value,
      });
      continue;
    }
    if ((field === 'oneOffKind' && kind !== 'one-off') || (!hasType && field === 'model')) continue;
    const slot = field === 'name' && hasType ? 'typeName' : field;
    if (!Object.hasOwn(labels, slot)) continue;
    const current = slot === 'name' ? item?.draft.name || item?.draft.readName :
      slot === 'oneOffKind' || slot === 'barcode' ? item?.draft[slot] : target.draft[slot];
    questions.push({
      key: keyOf(slot, value), slot, label: labels[slot], value, note, warning: instead(current, value),
      change: slot === 'name' ? { name: value, isNameTyped: true, readName: '' } : { [slot]: value },
    });
  }
  const values = questions.filter(chosen);
  const apply = () => {
    if (!('extra' in target) && selected) return target.onUse?.(selected);
    const changes: Partial<Draft> = selected ? { product: selected, partNumbers: '' } : {};
    const attributes: DraftAttribute[] = [];
    for (const question of values) {
      if (question.change) Object.assign(changes, question.change);
      if (question.attribute) attributes.push(question.attribute);
      if (question.number) changes.partNumbers = decideLine(changes.partNumbers ?? target.draft.partNumbers, question.number, '', true);
    }
    if (attributes.length) item?.extra.apply(attributes);
    target.onApply(changes);
  };
  const action = selected && !('extra' in target) ? `${target.action ?? 'Use'} type` :
    values.length ? `Apply ${values.length} ${values.length === 1 ? 'value' : 'values'}` : 'Apply';
  return { questions, count: values.length, shared, apply, action };
}
