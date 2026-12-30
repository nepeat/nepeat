import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { nameWithShelf, placedName } from '../../shared/names.js';
import { placesOf, type Labelled, type Nest } from '../../shared/tree.js';
import { isTier } from '../../shared/types.js';
import { Icon, ThingIcon } from '../icons.js';
import { Name } from '../ui.js';

/** What someone ticked or unticked, by ID. Everything else is as it is at first. */
export type Ticks = Readonly<Record<string, boolean>>;

/** At first only levels and locations are ticked. A shelf as a whole seldom needs a label, and a bin mostly has one already. */
export const isTicked = (ticks: Ticks, place: Labelled) => ticks[place.id] ?? (place.type === 'location' || isTier(place));

export const turn = (ticks: Ticks, places: readonly Labelled[], isWanted: boolean): Ticks => ({
  ...ticks,
  ...Object.fromEntries(places.map(({ id }) => [id, isWanted])),
});

interface BranchProps {
  ticks: Ticks;
  onChange: (ticks: Ticks) => void;
  /** What is in a place at first shows only after a tap. */
  isFolded?: boolean;
  share?: (id: string, name?: string) => ComponentChildren;
  bulk?: (place: Labelled, descendants: Labelled[]) => ComponentChildren;
}

interface ChoiceProps extends BranchProps {
  nests: readonly Nest[];
  disabled?: boolean;
  canHide?: boolean;
}

/** Which labels to print. Each checkbox is for one label. */
export function LabelChoice({ nests, disabled = false, canHide, ...branch }: ChoiceProps) {
  const { ticks, onChange } = branch;
  const [hidden, setHidden] = useState(false);
  const turnAll = (isWanted: boolean) => onChange(turn(ticks, nests.flatMap(placesOf), isWanted));
  return (
    <fieldset class="nests mx-0 mt-4 mb-0 min-w-0 border-0 p-0" disabled={disabled} aria-label="Labels to print">
      <div class="buttons mt-0 mb-1">
        <button type="button" onClick={() => turnAll(true)}>
          All
        </button>
        <button type="button" onClick={() => turnAll(false)}>
          None
        </button>
        {canHide && (
          <button
            type="button"
            class="link ml-auto scroll-mt-[max(1rem,var(--inset-top))]"
            aria-expanded={!hidden}
            onClick={(event) => {
              if (!hidden) event.currentTarget.scrollIntoView({ block: 'start' });
              setHidden(!hidden);
            }}
          >
            {hidden ? 'Show list' : 'Hide list'}
          </button>
        )}
      </div>
      <ul hidden={canHide && hidden}>
        {nests.map((nest) => (
          <Branch key={nest.place.id} nest={nest} {...branch} isTop />
        ))}
      </ul>
    </fieldset>
  );
}

const IN_GROUP = 'pointer-coarse:min-h-touch';

function Branch({ nest: { place, inside }, isTop = false, ...branch }: BranchProps & { nest: Nest; isTop?: boolean }) {
  const { ticks, onChange, share, bulk, isFolded } = branch;
  const [turned, setTurned] = useState(false);
  const isOpen = isTop || !isFolded || turned;
  const contents = inside.flatMap(placesOf);
  const levels = inside.map((each) => each.place).filter(isTier);
  const nested = levels.length ? contents.filter((each) => isTier(each) && !levels.includes(each)) : [];
  const group = (parts: Labelled[], label: string, where: string) => {
    const ticked = parts.filter((level) => isTicked(ticks, level)).length;
    return parts.length > 0 && (
      <label class={`nest-levels flex min-h-[2.25rem] flex-none cursor-pointer items-center gap-2 rounded-md border-[1.5px] border-line bg-surface px-2 whitespace-nowrap ${where}`}>
        <input
          type="checkbox"
          class="m-0 size-5 min-h-0 flex-none accent-ink"
          aria-label={`${label} of ${place.name}`}
          checked={ticked === parts.length}
          indeterminate={ticked > 0 && ticked < parts.length}
          onChange={() => onChange(turn(ticks, parts, ticked < parts.length))}
        />
        {label}
      </label>
    );
  };
  const allLevels = group(levels, 'All levels', bulk ? IN_GROUP : 'max-fold:col-start-1 max-fold:row-start-2 max-fold:mb-1 max-fold:ml-6 max-fold:justify-self-start');
  // Without its shelf above it, a level needs the name of that too.
  const name = isTop && place.path ? nameWithShelf({ ...place, path: place.path }) : placedName(place);
  return (
    <li class="has-[>.compact]:grid has-[>.compact]:grid-cols-[minmax(0,1fr)_auto] has-[>.compact]:items-center has-[>.compact]:gap-x-2">
      <div class="nest flex items-center gap-2 max-fold:grid max-fold:grid-cols-[minmax(0,1fr)_auto] max-fold:gap-0">
        <label class="flex min-h-touch min-w-0 flex-1 cursor-pointer items-center gap-2 whitespace-nowrap [--one-line:flex]">
          <input
            type="checkbox"
            class="m-0 size-6 min-h-0 flex-none accent-ink"
            checked={isTicked(ticks, place)}
            onChange={() => onChange(turn(ticks, [place], !isTicked(ticks, place)))}
          />
          <ThingIcon thing={place} />
          {place.elevation && <b class="elevation mr-0">{place.elevation}</b>}
          {place.code ? <Name of={{ name, code: place.code }} /> : <span class="truncate">{name}</span>}
        </label>
        {!isTop && isFolded && inside.length > 0 && (
          <button type="button" class="fold order-1 min-h-touch" aria-expanded={isOpen} aria-label={`Show what is in ${place.name}`} onClick={() => setTurned(!isOpen)}>
            <Icon name="chevron" />
          </button>
        )}
        {!bulk && allLevels}
      </div>
      {isTicked(ticks, place) && share?.(place.id, isTop && !inside.length ? undefined : name)}
      {((bulk && inside.length > 0) || nested.length > 0) && (
        <div class="col-span-full mb-1 ml-6 flex flex-wrap items-center gap-x-3 gap-y-2">
          {bulk && allLevels}
          {group(nested, 'Nested levels', IN_GROUP)}
          {bulk?.(place, contents)}
        </div>
      )}
      {isOpen && inside.length > 0 && (
        <ul class="col-span-full ml-3 border-l-2 border-line pl-3">
          {inside.map((each) => (
            <Branch key={each.place.id} nest={each} {...branch} />
          ))}
        </ul>
      )}
    </li>
  );
}
