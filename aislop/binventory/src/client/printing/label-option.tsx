import { useEffect, useState } from 'preact/hooks';
import type { PrinterTarget } from '../../shared/printers.js';
import type { LabelLength } from '../../shared/printing.js';
import { codeOf } from '../../shared/codes.js';
import { defaultName } from '../../shared/names.js';
import { placesOf, type Nest } from '../../shared/tree.js';
import { isShelf, isTier, type Thing, type ThingType } from '../../shared/types.js';
import { api } from '../api.js';
import { countLabels } from '../format.js';
import { useLoad, useSaved } from '../hooks.js';
import { Problem } from '../ui.js';
import { useKeptDraft } from '../unfinished.js';
import { isTicked, LabelChoice, type Ticks } from './choice.js';
import { usePrinting } from './jobs.js';
import { LabelDesign, useLabelLength } from './label.js';
import { printNewLabels } from './new-label.js';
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

/**
 * The checkbox for printing the label of something that is being added. This device remembers it for each kind of thing.
 * For shelves it is about the labels of their levels, and any of them can be left out.
 */
export function useLabelOption(thing: Unsaved, shelves: NewShelves | undefined, split: boolean, offered: boolean) {
  const [wanted, save] = useSaved('print-added', NEVER);
  const [length, setLength] = useLabelLength();
  const [ticks, setTicks] = useKeptDraft<Ticks>('labels', {});
  const [isChoosing, setChoosing] = useState(false);
  const [printBin, setPrintBin] = useState(false);
  const isWanted = offered && (split ? printBin : wanted[thing.type]);
  const nests = shelves ? nestsOf(shelves) : [];
  const parts = nests.flatMap(placesOf);
  const chosen = parts.filter((part) => isTicked(ticks, part));
  const isEachLevel = parts.every((part) => isTicked(ticks, part) === isTier(part));
  const [first] = chosen;
  const printing = isWanted && (!shelves || !!first);
  const { overview: data, error, load: reload } = usePrinting(printing);
  const picker = usePrinter(data, { reload });
  const shelf = nests.find((nest) => placesOf(nest).some((part) => part === first))?.place;
  const shown = first && shelf ? { ...thing, tier: first.tier, name: first === shelf ? first.name : `${shelf.name}\n${first.name}` } : thing;
  const panel = (
    <>
      <div class="ticks">
        <label>
          <input type="checkbox" checked={isWanted} onChange={() => split ? setPrintBin(!isWanted) : save({ ...wanted, [thing.type]: !isWanted })} />
          <span>{shelves ? `Print ${countLabels(chosen.length)}${isEachLevel ? ', one for each level' : ''}` : 'Print its label'}</span>
        </label>
      </div>
      {isWanted && shelves && (
        <button type="button" class="link" aria-expanded={isChoosing} onClick={() => setChoosing(!isChoosing)}>
          {isChoosing ? 'Hide the list' : 'Choose which labels'}
        </button>
      )}
      {isWanted && isChoosing && <LabelChoice nests={nests} ticks={ticks} onChange={setTicks} />}
      {printing && (
        <>
          {(!error || data) && <PrinterPicker {...picker} />}
          {error && <><Problem text={error} /><button type="button" onClick={reload}>Try again</button></>}
          {picker.printer && <Design printer={picker.printer} thing={shown} length={length} onLength={setLength} />}
        </>
      )}
    </>
  );
  /** Of the shelves that were saved, each followed by its levels, those whose label is wanted. */
  const choose = (added: readonly Thing[]) => {
    let shelf = -1;
    return added.filter((each) => {
      if (isShelf(each)) shelf++;
      return isTicked(ticks, { ...each, id: idOf(shelf, each.tier!) });
    });
  };
  const [requests] = useKeptDraft<Record<string, string>>('printRequests', {});
  const print = (added: readonly Thing[]) => {
    const things = shelves ? choose(added) : added;
    if (things.length > 0 && picker.printer) {
      const keys = things.map(({ id }) => requests[id] ??= crypto.randomUUID());
      void printNewLabels(things, length, picker.printer, keys);
    }
  };
  return { panel, print: printing ? print : undefined, unavailable: printing && !picker.printer };
}

interface DesignProps {
  printer: PrinterTarget;
  thing: Unsaved;
  length: LabelLength;
  onLength: (length: LabelLength) => void;
}

function Design({ printer, thing, length, onLength }: DesignProps) {
  const { data, error } = useLoad(api.session, []);
  const text = useSettled(thing.name, thing.assetTag);
  const label = { ...text, code: codeOf({ ...thing, id: EXAMPLE }) };
  return (
    <>
      <LabelDesign printer={printer} label={label} publicUrl={data?.publicUrl} length={length} onLength={onLength} />
      <p>
        <small>{label.code} is an example. The real code is made on saving.</small>
      </p>
      <Problem text={error} />
    </>
  );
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
