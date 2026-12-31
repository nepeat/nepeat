import { useState } from 'preact/hooks';
import type { Thing, ThingDetail } from '../shared/types.js';
import { api } from './api.js';
import { ask } from './dialog.js';
import { useDraft } from './hooks.js';
import { readDraft, toDraft, type Draft } from './thing-draft.js';
import { useKeptDraft } from './unfinished.js';
import { pairingName } from '../shared/pairing.js';
import type { AttributeValue } from '../shared/attributes.js';
import type { DraftAttribute, useAttributes } from './attributes.js';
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

const publicAttributes = (fields: AttributeValue[]) => fields.filter((field) => !pairingName(field.name));

interface EditBasis {
  draft: Draft;
  portable: boolean | null;
  attributes: AttributeValue[];
}

export function useThingDraft({ draft: initial, portable: initiallyPortable, attributes }: EditBasis, saved?: Thing, onLatest?: (data: ThingDetail) => void) {
  const [draft, setDraft] = useKeptDraft('thing', initial, (kept) => readDraft(initial, kept));
  const [before, setBefore] = useDraft(saved ? 'edit basis' : null, { draft: initial, portable: initiallyPortable, attributes },
    (kept) => ({ ...kept, attributes: [...kept.attributes, ...attributes.filter((field) => pairingName(field.name))] }),
    (basis) => ({ ...basis, attributes: publicAttributes(basis.attributes) }));
  const [stale, setStale] = useState(false);
  const [isPortable, setPortable] = useKeptDraft('portable', initiallyPortable);
  const changed = saved && (isPortable !== before.portable || !same(draft, before.draft));

  const loadLatest = async (extra: Pick<ReturnType<typeof useAttributes>, 'fields' | 'replace'>, loginChanged: boolean) => {
    if (!saved || !onLatest) return;
    const latest = await api.detail(saved.id);
    const fresh = { ...toDraft(latest.thing, latest.contents), version: latest.version };
    const { draft: merged, conflicts } = mergeEdit(before.draft, draft, fresh, latest.thing.tags);
    const fields = mergeAttributes(before.attributes, extra.fields, latest.attributes, conflicts);
    const warnings = [
      conflicts.length && `Also changed elsewhere: ${conflicts.join(', ')}.`,
      loginChanged && 'Check the factory login before saving. It may have changed.',
    ].filter(Boolean);
    if (warnings.length && !await ask({
      question: 'Keep your changes?',
      note: warnings.join(' '),
      yes: 'Keep mine',
      no: 'Cancel',
    })) return;
    if (isPortable === before.portable) setPortable(latest.thing.portable);
    setBefore({ draft: fresh, portable: latest.thing.portable, attributes: latest.attributes });
    setDraft(merged);
    extra.replace(fields);
    onLatest(latest);
    setStale(false);
  };
  return { draft, setDraft, isPortable, setPortable, changed, stale, setStale, loadLatest };
}
