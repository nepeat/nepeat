import { useMemo, useState } from 'preact/hooks';
import { plainText, tagged } from '../../shared/names.js';
import { BIG_LENGTH, SMALL_LENGTH } from '../../shared/printers.js';
import type { LabelLength, LabelPair } from '../../shared/printing.js';
import type { Labelled } from '../../shared/tree.js';
import { isPlaceType, isTier, type Reference, type Thing } from '../../shared/types.js';
import { queries, useServer } from '../server.js';
import { Problem } from '../ui.js';
import { useKeptDraft } from '../unfinished.js';
import { useLabelLength } from './label.js';
import type { LabelDesign } from './picture.js';

const ALL_SHELVES = 'shelves';
const NONE: LabelPair[] = [];
const other = (pair: LabelPair, id: string) => pair.bin.id === id ? pair.consumable : pair.bin;
const line = 'share-label flex items-center gap-2 wrap-anywhere';
const alone = 'col-span-full mt-2 min-h-touch in-[.nests]:mt-0 in-[.nests]:mb-2 in-[.nests]:ml-8';
const slim = 'mt-0 min-h-[2.25rem] min-w-0 whitespace-nowrap';
const isPair = (value: string | undefined) => !!value && value !== 'pole';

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

type Subject = Pick<Labelled, 'id' | 'type' | 'tier' | 'path' | 'look' | 'toolbox' | 'grid'> & Pick<Thing, 'drawer' | 'drawerSize'>;
const builtIn = (part: Subject) => part.look === 'built-in' || (isTier(part) && part.path?.at(-1)?.look === 'built-in');
type Options = { onCombine?: ((id: string) => void) | undefined; adding?: Reference & Pick<Thing, 'type' | 'path'> };
type Target = { id?: string; name?: string | undefined; inside?: string | undefined };

export function useDesigns(things: Subject[], tape: boolean, { onCombine, adding }: Options) {
  const regular = useLabelLength();
  const small = useState<LabelLength>(SMALL_LENGTH);
  const [chosen, setLength] = things.length && things.every((bin) => bin.drawer || bin.drawerSize || bin.toolbox || bin.grid || builtIn(bin)) ? small : regular;
  const [selected, select] = useKeptDraft<Record<string, string>>('paired-labels', {});
  const [defaults, setDefaults] = useKeptDraft<Record<string, string>>('label-kinds-inside', {});
  const [preview, show] = useState<string>();
  const [skipped, setSkipped] = useState<string>();
  const eligible = !adding && tape && things.some(({ type, tier }) => type === 'consumable' || (type === 'bin' && tier === null));
  const { data: pairs, error } = useServer({ ...queries.labelPairs, enabled: eligible });
  const data = eligible ? pairs : NONE;
  const choices = useMemo(() => {
    const bin = adding?.path.at(-1);
    if (adding?.type === 'consumable' && bin?.type === 'bin' && bin.tier === null) return byThing([{ bin, consumable: adding }]);
    return byThing(data ?? []);
  }, [data, adding]);
  const inherited = ({ type, path, tier }: Subject) => {
    if (adding && tier !== null) return defaults[ALL_SHELVES] ?? '';
    return isPlaceType(type) ? path?.reduce((value, { id }) => defaults[id] ?? value, '') ?? '' : '';
  };
  const kinds = new Map(things.filter((thing) => !builtIn(thing)).map((thing) => [thing.id, selected[thing.id] ?? inherited(thing)]));
  const kind = (id: string) => tape ? kinds.get(id) : undefined;
  const bigOnly = things.some(({ id }) => kind(id));
  const length = bigOnly ? BIG_LENGTH : chosen;
  const designFor = (id: string, saved?: Thing): LabelDesign => {
    if (kind(id) === 'pole') return 'pole';
    const pair = choices.get(id)?.find((pair) => other(pair, id).id === kind(id));
    return pair && saved ? { bin: pair.bin, consumable: saved } : pair;
  };
  const invalid = things.some(({ id }) => kind(id) && !designFor(id));
  const clearPairs = () => {
    select({});
    setDefaults({});
    setSkipped(undefined);
  };
  const picker = ({ id, name, inside }: Target, value: string, choose: (kind: string) => void) => (
    <label class={`${line} ${name ? `compact ${slim} col-start-2 w-[7.5rem]` : inside ? `${slim} flex-[1_1_11rem] justify-end` : alone}`}>
      <span class={name ? 'unseen' : undefined}>{name ? `Label kind for ${plainText(name)}` : 'Label kind'}</span>
      <select class={`min-w-0 text-ellipsis ${name || inside ? 'min-h-[2.25rem] px-1 py-1' : 'min-h-touch'} ${inside ? 'flex-[0_1_7.5rem]' : 'flex-1'}`} aria-label={inside && `Label kind inside ${plainText(inside)}`} value={value} onChange={(event) => choose(event.currentTarget.value)}>
        {value === 'mixed' && <option value="mixed" disabled>Mixed</option>}
        <option value="">QR code</option>
        <option value="pole">{name || inside ? 'Pole' : 'Pole · QR + barcode'}</option>
        {id && choices.get(id)?.map((pair) => {
          const partner = other(pair, id);
          return <option key={partner.id} value={partner.id}>{pair.bin.id === id ? 'Bin' : 'Item'} + {plainText(tagged(partner))}</option>;
        })}
      </select>
    </label>
  );
  const bulk = (place: Labelled | undefined, descendants: Labelled[]) => {
    if ((place && builtIn(place)) || descendants.every(builtIn)) return null;
    const id = place?.id ?? ALL_SHELVES;
    const current = defaults[id] ?? (place ? inherited(place) : '');
    const paired = descendants.some(({ id }) => isPair(kind(id)));
    const mixed = descendants.some(({ id }) => (kind(id) ?? current) !== current || (defaults[id] ?? current) !== current);
    const apply = (value: string) => {
      const next = { ...selected };
      const inside = { ...defaults, [id]: value };
      for (const { id } of descendants) {
        delete inside[id];
        if (!isPair(kind(id))) delete next[id];
      }
      select(next);
      setDefaults(inside);
      setSkipped(paired ? id : undefined);
      show(undefined);
    };
    return (
      <>
        {picker({ inside: place?.name }, mixed ? 'mixed' : current, apply)}
        {skipped === id && paired && <small class="basis-full" role="status">Paired labels kept their kind. Change them individually.</small>}
      </>
    );
  };
  const share = (id: string, name?: string) => {
    if (!kinds.has(id)) return null;
    const chosen = kind(id);
    const choose = (withId: string) => {
      show(id);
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
        <div class={`${line} ${alone}`}>
          <Problem text="These are no longer together." />
          <button type="button" onClick={() => choose('')}>Use this label alone</button>
        </div>
      );
    }
    return tape ? picker({ id, name }, chosen ?? '', choose) : null;
  };
  return { length, setLength, bigOnly, designFor, share, bulk: tape ? bulk : undefined, invalid, pairError: tape ? error : undefined, clearPairs, preview };
}
