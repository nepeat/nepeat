import { useEffect, useState } from 'preact/hooks';
import { codeOf } from '../../shared/codes.js';
import { defaultName } from '../../shared/names.js';
import { placesOf, type Nest } from '../../shared/tree.js';
import { isTier, type Thing, type ThingType } from '../../shared/types.js';
import { api } from '../api.js';
import { countLabels } from '../format.js';
import { useLoad, useSaved } from '../hooks.js';
import { Problem } from '../ui.js';
import { useKeptDraft } from '../unfinished.js';
import { batchOf } from './batch.js';
import { isTicked, LabelChoice, type Ticks } from './choice.js';
import { usePrinting } from './jobs.js';
import { LabelDesign } from './label.js';
import { sendNewLabel } from './new-label.js';
import { useDesigns } from './pairs.js';
import { PrinterPicker, usePrinter } from './picker.js';
import type { LabelContent } from './picture.js';

const NEVER: Record<ThingType, boolean> = { location: false, bin: false, asset: false, consumable: false };
const DRAW_AFTER = 150;

/** The server makes the ID while it saves, so the picture shows this one. */
const EXAMPLE = 'k7f3qx';

type Unsaved = Omit<LabelContent, 'code'> & Pick<Thing, 'type' | 'tier'>;

export interface NewShelves {
  names: readonly string[];
  tiers: number;
  portable: boolean;
}

/** Shelves have no ID before they are saved, so their number stands in for it. */
const idOf = (shelf: number, tier: number) => `${shelf}/${tier}`;

/** The shelves as they will be listed, each with its highest level first. */
const nestsOf = ({ names, tiers, portable }: NewShelves): Nest[] =>
  names.map((name, shelf) => {
    const part = (tier: number, name: string, inside: Nest[] = []): Nest => ({
      place: { id: idOf(shelf, tier), name, type: 'bin', tier, portable, elevation: '' },
      inside,
    });
    const levels = Array.from({ length: tiers }, (_, index) => tiers - index);
    return part(0, name, levels.map((tier) => part(tier, defaultName({ type: 'bin', product: null, tier }))));
  });

export function useLabelOption(thing: Unsaved, shelves: NewShelves | undefined, split: boolean, offered: boolean, parent?: Thing | null) {
  const [wanted, save] = useSaved('print-added', NEVER);
  const [ticks, setTicks] = useKeptDraft<Ticks>('labels', {});
  const [isChoosing, setChoosing] = useState(false);
  const [printBin, setPrintBin] = useState(false);
  const isWanted = offered && (split ? printBin : wanted[thing.type]);
  const nests = shelves ? nestsOf(shelves) : [];
  const parts = nests.flatMap(placesOf);
  const chosen = parts.filter((part) => isTicked(ticks, part));
  const isEachLevel = parts.every((part) => isTicked(ticks, part) === isTier(part));
  const printing = isWanted && (!shelves || chosen.length > 0);
  const { overview: data, error, load: reload } = usePrinting(printing);
  const picker = usePrinter(data, { reload });
  const { printer } = picker;
  const { data: session, error: sessionError } = useLoad(() => printing ? api.session() : Promise.resolve(null), [printing]);
  const example = { ...thing, id: thing.type, code: codeOf({ ...thing, id: EXAMPLE }), path: parent ? [...parent.path, parent] : [] };
  const designs = useDesigns(shelves ? chosen : [example], printer?.media === 'tape', { adding: example });
  const { length, setLength, designFor, share, bulk } = designs;
  const shown = chosen.find(({ id }) => id === designs.preview) ?? chosen[0];
  const shelf = nests.find(({ inside }) => inside.some(({ place }) => place === shown))?.place;
  const name = shown && shelf ? `${shelf.name}\n${shown.name}` : shown?.name ?? thing.name;
  const text = useSettled(name, thing.assetTag);
  const design = designFor(shown?.id ?? example.id);
  const panel = (
    <>
      <div class="ticks">
        <label>
          <input type="checkbox" checked={isWanted} onChange={() => split ? setPrintBin(!isWanted) : save({ ...wanted, [thing.type]: !isWanted })} />
          <span>{shelves ? `Print ${countLabels(chosen.length)}${isEachLevel ? ', one for each level' : ''}` : 'Print its label'}</span>
        </label>
      </div>
      {printing && (
        <>
          {(!error || data) && <PrinterPicker {...picker} />}
          {error && <><Problem text={error} /><button type="button" onClick={reload}>Try again</button></>}
          {printer && (
            <LabelDesign printer={printer} thing={{ ...example, ...text }} design={design} publicUrl={session?.publicUrl} length={length} onLength={setLength}>
              {shelves ? bulk?.(undefined, parts) : share(example.id)}
            </LabelDesign>
          )}
          {printer && <p><small>{example.code} is an example. The real code is made on saving.</small></p>}
          <Problem text={sessionError} />
        </>
      )}
      {isWanted && shelves && (
        <>
          <button type="button" class="link" aria-expanded={isChoosing} onClick={() => setChoosing(!isChoosing)}>
            {isChoosing ? 'Hide the list' : 'Choose which labels'}
          </button>
          {isChoosing && <LabelChoice nests={nests} ticks={ticks} onChange={setTicks} share={share} />}
        </>
      )}
    </>
  );
  const [requests] = useKeptDraft<Record<string, string>>('printRequests', {});
  const print = (added: readonly Thing[]) => {
    const labels = added.flatMap((thing, index) => {
      const part = parts[index];
      if (part && !isTicked(ticks, part)) return [];
      const request = requests[thing.id] ??= crypto.randomUUID();
      return [{ thing, request, design: designFor(part?.id ?? example.id, thing) }];
    });
    if (labels.length && printer) void sendNewLabel(batchOf(labels, printer, length));
  };
  return { panel, print: printing ? print : undefined, unavailable: printing && (!printer || designs.invalid) };
}

/** What was typed, once typing pauses. Drawing after every key would slow it down on a phone. */
function useSettled(name: string, assetTag: string) {
  const [settled, setSettled] = useState({ name, assetTag });
  useEffect(() => {
    const timer = setTimeout(() => setSettled({ name, assetTag }), DRAW_AFTER);
    return () => clearTimeout(timer);
  }, [name, assetTag]);
  return settled;
}
