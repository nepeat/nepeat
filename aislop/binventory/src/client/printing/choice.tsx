import { placesOf, type Labelled, type Nest } from '../../shared/tree.js';
import { isTier } from '../../shared/types.js';
import { describeType } from '../format.js';
import { Icon, iconOf } from '../icons.js';
import { Name } from '../ui.js';

/** What someone ticked or unticked, by ID. Everything else is as it is at first. */
export type Ticks = Readonly<Record<string, boolean>>;

/** At first only levels and locations are ticked. A shelf as a whole seldom needs a label, and a bin mostly has one already. */
export const isTicked = (ticks: Ticks, place: Labelled) => ticks[place.id] ?? (place.type === 'location' || isTier(place));

const turn = (ticks: Ticks, places: readonly Labelled[], isWanted: boolean): Ticks => ({
  ...ticks,
  ...Object.fromEntries(places.map(({ id }) => [id, isWanted])),
});

interface ChoiceProps {
  nests: readonly Nest[];
  ticks: Ticks;
  onChange: (ticks: Ticks) => void;
  disabled?: boolean;
}

/** Which labels to print. Each checkbox is for one label. */
export function LabelChoice({ nests, ticks, onChange, disabled = false }: ChoiceProps) {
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
      </div>
      <Branches nests={nests} ticks={ticks} onChange={onChange} />
    </fieldset>
  );
}

const Branches = ({ nests, ticks, onChange }: ChoiceProps) => (
  <ul>
    {nests.map(({ place, inside }) => {
      const levels = inside.map((each) => each.place).filter(isTier);
      const ticked = levels.filter((level) => isTicked(ticks, level)).length;
      return (
        <li key={place.id}>
          <div class="nest">
            <label>
              <input
                type="checkbox"
                checked={isTicked(ticks, place)}
                onChange={() => onChange(turn(ticks, [place], !isTicked(ticks, place)))}
              />
              <Icon name={iconOf(place)} label={describeType(place)} />
              {place.elevation && <b class="elevation">{place.elevation}</b>}
              {place.code ? <Name of={{ name: place.name, code: place.code }} /> : <span>{place.name}</span>}
            </label>
            {levels.length > 0 && (
              <label class="nest-levels">
                <input
                  type="checkbox"
                  aria-label={`All levels of ${place.name}`}
                  checked={ticked === levels.length}
                  indeterminate={ticked > 0 && ticked < levels.length}
                  onChange={() => onChange(turn(ticks, levels, ticked < levels.length))}
                />
                All levels
              </label>
            )}
          </div>
          {inside.length > 0 && <Branches nests={inside} ticks={ticks} onChange={onChange} />}
        </li>
      );
    })}
  </ul>
);
