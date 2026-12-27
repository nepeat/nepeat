import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { isPlaceType, isShelf, isTier, type Look, type PathNode, type RackView, type Standing, type Thing } from '../shared/types.js';
import { isSame } from '../shared/codes.js';
import { plainText, tagged } from '../shared/names.js';
import { describeCount } from './format.js';
import { Icon, iconOf } from './icons.js';
import { Name, Section } from './ui.js';
import './rack.css';

/** The frame of a shelf. One that moves stands on wheels. */
const frameOf = ({ look, portable }: { look: Look; portable: boolean }) =>
  `rack rack-${look} ${portable ? 'rack-rolling' : ''}`;

/** A small one with nothing on it. */
export const RackSketch = (props: { look: Look; portable: boolean }) => (
  <span class={`${frameOf(props)} rack-sketch`} aria-hidden="true">
    {[4, 3, 2, 1].map((tier) => (
      <i key={tier} class="rack-level" />
    ))}
  </span>
);

/** Something in use or lost still belongs there, but nobody finds it there now. */
const isAway = ({ state, sighting }: Standing) => state === 'in_use' || sighting === 'lost';

const kindOf = ({ type, portable }: Standing) => (!isPlaceType(type) ? 'loose' : portable ? 'tote' : 'fixed');

/** Bins stand beside each other. Loose things are smaller, so two of them stand on top of each other. */
function columnsOf(things: readonly Standing[]): Standing[][] {
  const loose = things.filter((thing) => kindOf(thing) === 'loose');
  const pairs = loose.flatMap((_, index) => (index % 2 === 0 ? [loose.slice(index, index + 2)] : []));
  return [...things.filter((thing) => kindOf(thing) !== 'loose').map((thing) => [thing]), ...pairs];
}

/** The columns that there is room for, and how many things are left out. What is marked is never left out. */
export function fit(things: readonly Standing[], room: number, marked?: string): { columns: Standing[][]; more: number } {
  const columns = columnsOf(things);
  if (columns.length <= room) return { columns, more: 0 };
  const shown = columns.slice(0, Math.max(0, room - 1));
  const wanted = columns.find((column) => column.some(({ id }) => isSame(id, marked)));
  if (wanted && !shown.includes(wanted)) shown.splice(0, 1, wanted);
  return { columns: shown, more: things.length - shown.flat().length };
}

/** How many columns of this width, in em, fit between the posts, which take `around`. */
function useRoom<T extends HTMLElement>(column: number, around: number) {
  const place = useRef<T>(null);
  const [room, setRoom] = useState(3);
  useLayoutEffect(() => {
    const measure = () => {
      const em = parseFloat(getComputedStyle(place.current!).fontSize);
      setRoom(Math.max(1, Math.floor((place.current!.clientWidth / em - around) / column)));
    };
    measure();
    const watching = new ResizeObserver(measure);
    watching.observe(place.current!);
    return () => watching.disconnect();
  }, [column, around]);
  return { place, room };
}

const boxClass = (thing: Standing, marked?: string) =>
  `box box-${kindOf(thing)} ${isAway(thing) ? 'box-away' : ''} ${isSame(thing.id, marked) ? 'box-marked' : ''}`;

interface DrawingProps {
  rack: RackView;
  /** What names a thing on it, or a level, to find at once. */
  marked?: string | undefined;
}

const isMarked = ({ level, things }: RackView['levels'][number], marked: string | undefined) =>
  [level, ...things].some(({ id }) => isSame(id, marked));

/** The shelf from the front. A box opens the thing, and everything around it the level. */
export function RackDrawing({ rack, marked }: DrawingProps) {
  const { shelf, levels } = rack;
  const { place, room } = useRoom<HTMLOListElement>(6.4, 2.6);
  useEffect(() => {
    if (marked) place.current?.querySelector('.rack-marked')?.scrollIntoView({ block: 'nearest' });
  }, [marked]);
  return (
    <ol class={`${frameOf(shelf)} rack-full`} aria-label={`${shelf.name} from the front`} ref={place}>
      {levels.map((each) => {
        const { level, things } = each;
        const { columns, more } = fit(things, room, marked);
        return (
          <li key={level.id} class={`rack-level ${isMarked(each, marked) ? 'rack-marked' : ''}`}>
            <a class="rack-free" href={`/${level.code}`} aria-label={`${plainText(tagged(level))}, ${describeCount(things.length)}`}>
              <span class="rack-plate">
                <Name of={level} />
              </span>
            </a>
            {things.length === 0 ? (
              <a class="rack-empty" href={`/stow/${level.code}`} aria-label={`Stow on ${level.name}`}>
                <Icon name="add" />
                Stow here
              </a>
            ) : (
              <ul class="rack-things" aria-label={`On ${level.name}`}>
                {columns.map((column) => (
                  <li key={column[0]!.id} class="rack-column">
                    {column.map((thing) => (
                      <a key={thing.id} class={boxClass(thing, marked)} href={`/${thing.code}?in=${level.code}`}>
                        <span class="box-name" title={plainText(tagged(thing))}>
                          <Name of={thing} />
                        </span>
                      </a>
                    ))}
                  </li>
                ))}
                {more > 0 && (
                  <li>
                    <a class="rack-more" href={`/${level.code}`} aria-label={`${more} more on ${level.name}`}>
                      +{more}
                    </a>
                  </li>
                )}
              </ul>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** The same without names, for seeing at a glance where there is room, or where to reach. */
function SmallRack({ rack: { shelf, levels }, marked }: DrawingProps) {
  const { place, room } = useRoom<HTMLSpanElement>(3.5, 2.5);
  return (
    <span class={`${frameOf(shelf)} rack-small`} style={{ '--levels': levels.length }} aria-hidden="true" ref={place}>
      {levels.map((each) => {
        const { columns, more } = fit(each.things, room, marked);
        return (
          <span key={each.level.id} class={`rack-level ${isMarked(each, marked) ? 'rack-marked' : ''}`}>
            <span class="rack-things">
              {columns.map((column) => (
                <span key={column[0]!.id} class="rack-column">
                  {column.map((thing) => (
                    <i key={thing.id} class={boxClass(thing, marked)} />
                  ))}
                </span>
              ))}
              {more > 0 && <b class="rack-more">+{more}</b>}
            </span>
          </span>
        );
      })}
    </span>
  );
}

/** The shelves of a place beside each other. */
export const Racks = ({ racks }: { racks: RackView[] }) => (
  <Section title="Shelves">
    <ul class="racks">
      {racks.map((rack) => (
        <li key={rack.shelf.id}>
          <a href={`/${rack.shelf.code}`}>
            <SmallRack rack={rack} />
            <span class="rack-name">
              <b>
                <Name of={rack.shelf} />
              </b>
              <span class="unseen">
                {rack.levels.map(({ level, things }) => `${level.name}: ${describeCount(things.length)}`).join(', ')}
              </span>
            </span>
          </a>
        </li>
      ))}
    </ul>
  </Section>
);

/** Where to reach for something that stands on a shelf, also when it is in a bin there. */
export function Reach({ thing, rack }: { thing: Thing; rack: RackView }) {
  const around: PathNode[] = [...thing.path, thing];
  const at = around.map(isTier).lastIndexOf(true);
  const level = around[at];
  if (!level) return null;
  const box = around[at + 1] ?? level;
  return (
    <a class="reach" href={`/${rack.shelf.code}?at=${box.code}`}>
      <SmallRack rack={rack} marked={box.code} />
      <span>
        <b>
          <Name of={level} />
        </b>
        <small>
          <Name of={rack.shelf} />
        </small>
      </span>
    </a>
  );
}

/** What is drawn on the page of a place, above the list of what is in it. */
export function Drawings({ thing, racks = [], marked }: { thing: Thing; racks?: RackView[] | undefined; marked?: string | undefined }) {
  if (isShelf(thing)) return racks[0] ? <RackDrawing rack={racks[0]} marked={marked} /> : null;
  return drawsShelvesOf(thing, racks) ? <Racks racks={racks} /> : null;
}

/** Whether the shelves are inside this place, and not around it. */
export const drawsShelvesOf = (thing: Thing, racks: RackView[] = []) =>
  racks.length > 0 && !isShelf(thing) && !thing.path.some(({ id }) => id === racks[0]!.shelf.id);
