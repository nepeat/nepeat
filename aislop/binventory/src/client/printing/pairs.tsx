import { useMemo } from 'preact/hooks';
import { plainText, tagged } from '../../shared/names.js';
import { CODE_ONLY_LENGTH, type LabelLength, type LabelPair } from '../../shared/printing.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { useDraft, useLive } from '../hooks.js';
import { Problem } from '../ui.js';
import { useLabelLength } from './label.js';
import type { LabelDesign } from './picture.js';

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

export function useDesigns(things: Thing[], onCombine?: (id: string) => void) {
  const [length, saveLength] = useLabelLength();
  const [selected, select] = useDraft<Record<string, string>>('paired-labels', {});
  const eligible = things.some((thing) => thing.type === 'bin' || thing.type === 'consumable');
  const { data, error } = useLive(() => eligible ? api.labelPairs() : Promise.resolve([]), [eligible]);
  const choices = useMemo(() => byThing(data ?? []), [data]);
  const kind = (id: string) => length === CODE_ONLY_LENGTH ? undefined : selected[id];
  const designFor = (id: string): LabelDesign =>
    kind(id) === 'pole' ? 'pole' : choices.get(id)?.find((pair) => other(pair, id).id === kind(id));
  const invalid = things.some(({ id }) => kind(id) && !designFor(id));
  const setLength = (next: LabelLength) => {
    if (next === CODE_ONLY_LENGTH) select({});
    saveLength(next);
  };
  const share = (id: string) => {
    const options = choices.get(id) ?? [];
    const chosen = kind(id);
    const choose = (withId: string) => {
      const next = { ...selected, [id]: withId };
      if (withId && withId !== 'pole') {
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
    if (length === CODE_ONLY_LENGTH) return null;
    return (
      <label class="share-label">
        <span>Label kind</span>
        <select value={chosen ?? ''} onChange={(event) => choose(event.currentTarget.value)}>
          <option value="">QR code</option>
          <option value="pole">Pole · QR + barcode</option>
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
  return { length, setLength, designFor, share, invalid, pairError: error, clearPairs: () => select({}) };
}
