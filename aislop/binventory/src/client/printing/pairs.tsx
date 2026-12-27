import { useMemo, useState } from 'preact/hooks';
import { plainText, tagged } from '../../shared/names.js';
import { CODE_ONLY_LENGTH, type LabelLength, type LabelPair } from '../../shared/printing.js';
import type { Labelled } from '../../shared/tree.js';
import { isPlaceType, type Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { useDraft, useLive } from '../hooks.js';
import { Problem } from '../ui.js';
import { useLabelLength } from './label.js';
import type { LabelDesign } from './picture.js';

const other = (pair: LabelPair, id: string) => pair.bin.id === id ? pair.consumable : pair.bin;
const isPair = (value: string | undefined) => !!value && value !== 'pole';

const Kinds = ({ compact = false }: { compact?: boolean }) => (
  <>
    <option value="">QR code</option>
    <option value="pole">{compact ? 'Pole' : 'Pole · QR + barcode'}</option>
  </>
);

function byThing(pairs: LabelPair[]) {
  const choices = new Map<string, LabelPair[]>();
  for (const pair of pairs) {
    const items = choices.get(pair.bin.id) ?? [];
    items.push(pair);
    choices.set(pair.bin.id, items);
    choices.set(pair.consumable.id, [pair]);
  }
  return choices;
}

export function useDesigns(things: Thing[], tape: boolean, onCombine?: (id: string) => void) {
  const [length, saveLength] = useLabelLength();
  const simple = !tape || length === CODE_ONLY_LENGTH;
  const [selected, select] = useDraft<Record<string, string>>('paired-labels', {});
  const [defaults, setDefaults] = useDraft<Record<string, string>>('label-kinds-inside', {});
  const [skipped, setSkipped] = useState<string>();
  const eligible = !simple && things.some((thing) => thing.type === 'bin' || thing.type === 'consumable');
  const { data, error } = useLive(() => eligible ? api.labelPairs() : Promise.resolve([]), [eligible]);
  const choices = useMemo(() => byThing(data ?? []), [data]);
  const inherited = ({ type, path }: Labelled) => {
    let value = '';
    if (isPlaceType(type)) {
      for (const { id } of path ?? []) value = defaults[id] ?? value;
    }
    return value;
  };
  const kinds = new Map(things.map((thing) => [thing.id, selected[thing.id] ?? inherited(thing)]));
  const kind = (id: string) => simple ? undefined : kinds.get(id);
  const designFor = (id: string): LabelDesign =>
    kind(id) === 'pole' ? 'pole' : choices.get(id)?.find((pair) => other(pair, id).id === kind(id));
  const invalid = things.some(({ id }) => kind(id) && !designFor(id));
  const clearPairs = () => {
    select({});
    setDefaults({});
    setSkipped(undefined);
  };
  const setLength = (next: LabelLength) => {
    if (next === CODE_ONLY_LENGTH) clearPairs();
    saveLength(next);
  };
  const bulk = (place: Labelled, descendants: Labelled[]) => {
    const current = defaults[place.id] ?? inherited(place);
    const paired = descendants.some(({ id }) => isPair(kind(id)));
    const mixed = descendants.some(({ id }) => (kind(id) ?? current) !== current || (defaults[id] ?? current) !== current);
    const apply = (value: string) => {
      const next = { ...selected };
      const inside = { ...defaults, [place.id]: value };
      for (const { id } of descendants) {
        delete inside[id];
        if (!isPair(kind(id))) delete next[id];
      }
      select(next);
      setDefaults(inside);
      setSkipped(paired ? place.id : undefined);
    };
    return (
      <>
        <label class="share-label">
          Label kind
          <select
            aria-label={`Label kind inside ${plainText(place.name)}`}
            value={mixed ? 'mixed' : current}
            onChange={(event) => apply(event.currentTarget.value)}
          >
            {mixed && <option value="mixed" disabled>Mixed</option>}
            <Kinds compact />
          </select>
        </label>
        {skipped === place.id && paired && <small role="status">Paired labels kept their kind. Change them individually.</small>}
      </>
    );
  };
  const share = (id: string, name?: string) => {
    const options = choices.get(id) ?? [];
    const chosen = kind(id);
    const choose = (withId: string) => {
      const next = { ...selected, [id]: withId };
      if (isPair(withId)) {
        if (next[withId] === id) delete next[withId];
        onCombine?.(withId);
      }
      select(next);
    };
    if (chosen && !designFor(id)) {
      if (!data) return null;
      return (
        <div class="share-label">
          <Problem text="These are no longer together." />
          <button type="button" onClick={() => choose('')}>Use this label alone</button>
        </div>
      );
    }
    if (simple) return null;
    return (
      <label class={name ? 'share-label compact' : 'share-label'}>
        <span class={name ? 'unseen' : undefined}>{name ? `Label kind for ${plainText(name)}` : 'Label kind'}</span>
        <select value={chosen ?? ''} onChange={(event) => choose(event.currentTarget.value)}>
          <Kinds compact={!!name} />
          {options.map((pair) => {
            const partner = other(pair, id);
            return (
              <option key={partner.id} value={partner.id}>
                {pair.bin.id === id ? 'Bin' : 'Item'} + {plainText(tagged(partner))}
              </option>
            );
          })}
        </select>
      </label>
    );
  };
  return { length, setLength, designFor, share, bulk: simple ? undefined : bulk, invalid, pairError: simple ? undefined : error, clearPairs };
}
