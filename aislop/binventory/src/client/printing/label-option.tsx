import { useEffect, useState } from 'preact/hooks';
import { prefixOf } from '../../shared/codes.js';
import { CASE, DEFAULT_GRID } from '../../shared/cases.js';
import { defaultName } from '../../shared/names.js';
import { placesOf, type Nest } from '../../shared/tree.js';
import { isTier, type Thing, type ThingType } from '../../shared/types.js';
import { api } from '../api.js';
import { countLabels } from '../format.js';
import { useSaved } from '../hooks.js';
import { useOnce } from '../server.js';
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

type Unsaved = Omit<LabelContent, 'code'> & Pick<Thing, 'type' | 'tier' | 'drawer' | 'grid'> & Partial<Pick<Thing, 'serialNumber'>>;

export interface NewShelves {
  names: readonly string[];
  tiers: number;
  portable: boolean;
  look?: Thing['look'];
  doors?: Thing['doors'];
}

/** A toolbox and its cases, from the top down. */
export interface NewToolbox {
  name: string;
  cases: readonly string[];
  portable: boolean;
}

function toolboxOf({ name, cases, portable }: NewToolbox): Nest {
  const place = { type: 'bin', tier: null, portable, elevation: '' } as const;
  return {
    place: { ...place, id: 'toolbox', name, toolbox: { slots: cases.length } },
    inside: cases.map((name, index) => ({ place: { ...place, id: `case/${index}`, name: name || CASE, drawer: String(index + 1), grid: DEFAULT_GRID, portable: true }, inside: [] })),
  };
}

/** Shelves have no ID before they are saved, so their number stands in for it. */
const idOf = (shelf: number, tier: number) => `${shelf}/${tier}`;

/** The shelves as they will be listed, each with its highest level first. */
const nestsOf = ({ names, tiers, portable, look = null }: NewShelves): Nest[] =>
  names.map((name, shelf) => {
    const part = (tier: number, name: string, inside: Nest[] = []): Nest => ({
      place: { id: idOf(shelf, tier), name, type: 'bin', tier, portable, look, elevation: '' },
      inside,
    });
    const levels = Array.from({ length: tiers }, (_, index) => tiers - index);
    return part(0, name, levels.map((tier) => part(tier, defaultName({ type: 'bin', product: null, tier }))));
  });

export function useLabelOption(thing: Unsaved, several: NewShelves | NewToolbox | undefined, split: boolean, offered: boolean, parent?: Thing | null) {
  const shelves = several && 'tiers' in several ? several : undefined;
  const [wanted, save] = useSaved(thing.drawer ? 'print-drawer' : 'print-added', NEVER);
  const [turned, setTicks] = useKeptDraft<Ticks>('labels', {});
  const [isChoosing, setChoosing] = useState(false);
  const [printBin, setPrintBin] = useState(false);
  const isWanted = offered && (split ? printBin : wanted[thing.type]);
  const nests = shelves ? nestsOf(shelves) : several ? [toolboxOf(several as NewToolbox)] : [];
  const parts = nests.flatMap(placesOf);
  // A toolbox and each of its cases get one at first.
  const ticks = shelves ? turned : { ...Object.fromEntries(parts.map(({ id }) => [id, true])), ...turned };
  const chosen = parts.filter((part) => isTicked(ticks, part));
  const isEachLevel = parts.every((part) => isTicked(ticks, part) === isTier(part));
  const printing = isWanted && (!several || chosen.length > 0);
  const { overview: data, error, load: reload } = usePrinting(printing);
  const picker = usePrinter(data, { reload });
  const { printer } = picker;
  const { data: session, error: sessionError } = useOnce(['session'], printing && api.session);
  const example = { ...thing, id: thing.type, code: `${prefixOf(thing)}-example`, path: parent ? [...parent.path, parent] : [] };
  const designs = useDesigns(several ? chosen : [example], printer?.media === 'tape', { adding: example });
  const { length, setLength, bigOnly, designFor, share, bulk } = designs;
  const shown = chosen.find(({ id }) => id === designs.preview) ?? chosen[0];
  const shelf = shelves && nests.find(({ inside }) => inside.some(({ place }) => place === shown))?.place;
  const around = shelf ?? (shown?.drawer && shown.name === CASE ? nests[0]!.place : undefined);
  const name = shown && around ? `${around.name}\n${shown.name}` : shown?.name ?? thing.name;
  const text = useSettled(name, thing.assetTag);
  const design = designFor(shown?.id ?? example.id);
  const preview = shelves && shown && shown.tier !== null && !design
    ? { shelfMap: { levels: shelves.tiers, level: shown.tier, look: shelves.look ?? 'steel', doors: shelves.doors ?? [] } }
    : {};
  const panel = (
    <>
      <div class="ticks">
        <label>
          <input type="checkbox" checked={isWanted} onChange={() => split ? setPrintBin(!isWanted) : save({ ...wanted, [thing.type]: !isWanted })} />
          <span>{several ? `Print ${countLabels(chosen.length)}${isEachLevel ? ', one for each level' : ''}` : 'Print its label'}</span>
        </label>
      </div>
      {printing && (
        <>
          {(!error || data) && <PrinterPicker {...picker} />}
          {error && <><Problem text={error} /><button type="button" onClick={reload}>Try again</button></>}
          {printer && (
            <LabelDesign printer={printer} thing={{ ...example, ...text, ...preview }} design={design} publicUrl={session?.publicUrl} length={length} onLength={setLength} bigOnly={bigOnly} itemLabel={data?.defaultItemLabel}>
              {several ? bulk?.(undefined, parts) : share(example.id)}
            </LabelDesign>
          )}
          <Problem text={sessionError} />
        </>
      )}
      {isWanted && several && (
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
    if (labels.length && printer) void sendNewLabel(batchOf(labels, printer, length, {}, data?.defaultItemLabel));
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
