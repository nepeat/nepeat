import { useMemo } from 'preact/hooks';
import { plainText, tagged } from '../../shared/names.js';
import { CODE_ONLY_LENGTH, type LabelLength, type LabelPair } from '../../shared/printing.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { useDraft, useLive } from '../hooks.js';
import { Name, Problem } from '../ui.js';
import { useLabelLength } from './label.js';

const other = (pair: LabelPair, id: string) => pair.bin.id === id ? pair.consumable : pair.bin;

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

export function usePairs(things: Thing[], onCombine?: (id: string) => void) {
  const [length, saveLength] = useLabelLength();
  const [selected, select] = useDraft<Record<string, string>>('paired-labels', {});
  const eligible = things.some((thing) => thing.type === 'bin' || thing.type === 'consumable');
  const { data, error } = useLive(() => eligible ? api.labelPairs() : Promise.resolve([]), [eligible]);
  const choices = useMemo(() => byThing(data ?? []), [data]);
  const paired = (id: string) => length === CODE_ONLY_LENGTH ? undefined : selected[id];
  const pairFor = (id: string) => choices.get(id)?.find((pair) => other(pair, id).id === paired(id));
  const invalid = things.some(({ id }) => paired(id) && !pairFor(id));
  const setLength = (next: LabelLength) => {
    if (next === CODE_ONLY_LENGTH) select({});
    saveLength(next);
  };
  const share = (id: string) => {
    const options = choices.get(id) ?? [];
    const chosen = paired(id);
    const choose = (withId: string) => {
      const next = { ...selected, [id]: withId };
      if (withId) {
        if (next[withId] === id) delete next[withId];
        onCombine?.(withId);
      }
      select(next);
    };
    if (chosen && !pairFor(id)) {
      if (!data) return null;
      return (
        <div class="share-label">
          <Problem text="These are no longer together." />
          <button type="button" onClick={() => choose('')}>Use this label alone</button>
        </div>
      );
    }
    const first = options[0];
    if (!first) return null;
    if (length === CODE_ONLY_LENGTH) return <small class="share-label">Choose 75 or 100 mm to share a label.</small>;
    const partner = other(first, id);
    return options.length === 1 ? (
      <label class="share-label">
        <input type="checkbox" checked={Boolean(chosen)} onChange={() => choose(chosen ? '' : partner.id)} />
        <span>Share label with <Name of={partner} /></span>
      </label>
    ) : (
      <label class="share-label">
        <span>Share label with</span>
        <select value={chosen ?? ''} onChange={(event) => choose(event.currentTarget.value)}>
          <option value="">Bin only</option>
          {options.map(({ consumable }) => (
            <option key={consumable.id} value={consumable.id}>{plainText(tagged(consumable))}</option>
          ))}
        </select>
      </label>
    );
  };
  return { length, setLength, pairFor, share, invalid, pairError: error, clearPairs: () => select({}) };
}
