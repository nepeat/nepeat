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
    <fieldset class="nests" disabled={disabled} aria-label="Labels to print">
      <div class="buttons">
        <button type="button" onClick={() => turnAll(true)}>
          All
        </button>
        <button type="button" onClick={() => turnAll(false)}>
          None
        </button>
        {canHide && (
          <button
            type="button"
            class="link toggle-choices"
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

function Branch({ nest: { place, inside }, isTop = false, ...branch }: BranchProps & { nest: Nest; isTop?: boolean }) {
  const { ticks, onChange, share, bulk, isFolded } = branch;
  const [turned, setTurned] = useState(false);
  const isOpen = isTop || !isFolded || turned;
  const contents = inside.flatMap(placesOf);
  const levels = inside.map((each) => each.place).filter(isTier);
  const nested = levels.length ? contents.filter((each) => isTier(each) && !levels.includes(each)) : [];
  const group = (parts: Labelled[], label: string) => {
    const ticked = parts.filter((level) => isTicked(ticks, level)).length;
    return parts.length > 0 && (
      <label class="nest-levels">
        <input
          type="checkbox"
          aria-label={`${label} of ${place.name}`}
          checked={ticked === parts.length}
          indeterminate={ticked > 0 && ticked < parts.length}
          onChange={() => onChange(turn(ticks, parts, ticked < parts.length))}
        />
        {label}
      </label>
    );
  };
  const allLevels = group(levels, 'All levels');
  // Without its shelf above it, a level needs the name of that too.
  const name = isTop && place.path ? nameWithShelf({ ...place, path: place.path }) : placedName(place);
  return (
    <li>
      <div class="nest">
        <label>
          <input
            type="checkbox"
            checked={isTicked(ticks, place)}
            onChange={() => onChange(turn(ticks, [place], !isTicked(ticks, place)))}
          />
          <ThingIcon thing={place} />
          {place.elevation && <b class="elevation">{place.elevation}</b>}
          {place.code ? <Name of={{ name, code: place.code }} /> : <span>{name}</span>}
        </label>
        {!isTop && isFolded && inside.length > 0 && (
          <button type="button" class="fold" aria-expanded={isOpen} aria-label={`Show what is in ${place.name}`} onClick={() => setTurned(!isOpen)}>
            <Icon name="chevron" />
          </button>
        )}
        {!bulk && allLevels}
      </div>
      {isTicked(ticks, place) && share?.(place.id, isTop && !inside.length ? undefined : name)}
      {((bulk && inside.length > 0) || nested.length > 0) && (
        <div class="nest-group">
          {bulk && allLevels}
          {group(nested, 'Nested levels')}
          {bulk?.(place, contents)}
        </div>
      )}
      {isOpen && inside.length > 0 && (
        <ul>
          {inside.map((each) => (
            <Branch key={each.place.id} nest={each} {...branch} />
          ))}
        </ul>
      )}
    </li>
  );
}
