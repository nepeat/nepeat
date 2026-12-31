import { pairingName } from '../shared/pairing.js';
import type { AttributeValue } from '../shared/attributes.js';
import type { DraftAttribute } from './attributes.js';
import type { Draft } from './pages/edit.js';
import { tagPatch } from './tags.js';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const groups: [string, ...(keyof Draft)[]][] = [
  ['Name', 'name', 'readName', 'isNameTyped'],
  ['Kind', 'offer', 'oneOffKind'],
  ['Quantity and lots', 'quantity', 'level', 'trackLots', 'lots'],
  ['Type', 'product', 'typeName', 'vendor', 'model', 'partNumbers'],
  ['Serial number', 'serialNumber', 'serialUnknown'],
  ['Price', 'price', 'currency'],
  ['Shelf', 'tiers', 'doors', 'look', 'locations'],
];

export function mergeEdit(before: Draft, typed: Draft, latest: Draft, tags: string[] = []) {
  const draft = { ...latest };
  const conflicts: string[] = [];
  const handled = new Set<string>(['version', 'tags', 'originalTags']);
  const merge = (name: string, keys: (keyof Draft)[]) => {
    for (const key of keys) handled.add(key);
    const differs = (a: Draft, b: Draft) => keys.some((key) => !same(a[key], b[key]));
    if (!differs(before, typed)) return;
    if (differs(before, latest) && differs(typed, latest)) conflicts.push(name);
    for (const key of keys) Object.assign(draft, { [key]: typed[key] });
  };
  for (const [name, ...keys] of groups) merge(name, keys);
  for (const key of Object.keys(typed) as (keyof Draft)[]) {
    if (!handled.has(key)) merge(key[0]!.toUpperCase() + key.slice(1).replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`), [key]);
  }
  if (typed.tags) {
    const { addTags = [], removeTags = [] } = tagPatch(typed.originalTags, typed.tags);
    const kept = tagPatch(removeTags, tags).addTags ?? [];
    draft.originalTags = tags;
    draft.tags = [...kept, ...tagPatch(kept, addTags).addTags ?? []];
  }
  return { draft, conflicts };
}

export function mergeAttributes(before: AttributeValue[], typed: DraftAttribute[], latest: AttributeValue[], conflicts: string[]) {
  const fields: DraftAttribute[] = [...latest];
  const ids = new Set([...before, ...typed].map((field) => field.id));
  for (const id of ids) {
    if (id === undefined) continue;
    const old = before.find((field) => field.id === id);
    const mine = typed.find((field) => field.id === id);
    const current = latest.find((field) => field.id === id);
    if (old?.value === mine?.value || current?.value === mine?.value) continue;
    if (current?.value !== old?.value) conflicts.push((mine ?? old)!.name);
    if (current) fields.splice(fields.indexOf(current), 1);
    if (mine) fields.push({ ...current, ...mine });
  }
  for (const field of typed) {
    if (field.id !== undefined) continue;
    const current = fields.find((entry) => entry.name.toLowerCase() === field.name.toLowerCase());
    if (!current) fields.push(field);
    else if (field.value && current.value !== field.value) {
      conflicts.push(field.name);
      fields.splice(fields.indexOf(current), 1, { ...current, value: field.value });
    }
  }
  return fields;
}

export const publicAttributes = (fields: AttributeValue[]) => fields.filter((field) => !pairingName(field.name));
