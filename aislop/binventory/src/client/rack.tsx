import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { isPlaceType, isShelf, isTier, type Door, type Look, type OnLevel, type PathNode, type RackView, type Standing, type Thing } from '../shared/types.js';
import { isSame } from '../shared/codes.js';
import { fullName, plainText, tagged } from '../shared/names.js';
import { DateBadge, dateHint, dateWarning, DrawingHint } from './date-hint.js';
import { describeCount } from './format.js';
import { Icon } from './icons.js';
import { SplitSketch } from './slots.js';
import { CaseSketch } from './case.js';
import { AmmoSketch } from './ammo.js';
import { DrawerSketch } from './drawers.js';
import { reach } from './reach.js';
import { ToolboxSketch } from './toolbox.js';
import { Name, Names, Section } from './ui.js';
import './rack.css';

/** The frame of a shelf. One that moves stands on wheels. */
type Frame = { look: Look; portable: boolean; doors?: Door[] | undefined };
const frameOf = ({ look, portable, doors }: Frame) =>
  `rack rack-${look} ${look === 'built-in' ? doors?.length ? 'rack-hinged' : '' : portable ? 'rack-rolling' : ''}`;

export const doorName = (doors: Door[], index: number) =>
  doors.length === 1 ? 'Door' : doors.length === 2 ? index === 0 ? 'Lower door' : 'Upper door' : `Door ${index + 1}`;

function front(doors: Door[] = [], level: number, marked = false) {
  const index = doors.findIndex(({ from, to }) => from <= level && level <= to);
  const divider = level > 1 && (doors[index]?.from === level || doors.some(({ to }) => to === level - 1));
  return {
    name: doors[index] && doorName(doors, index),
    className: `rack-level ${marked ? 'rack-marked' : ''} ${divider ? 'rack-divider' : ''}`,
  };
}

/** Each door is one piece beside all of its levels, and hangs on two hinges. */
const doorsOf = ({ look, doors }: Frame, levels: number, Door: 'li' | 'i') =>
  look === 'built-in' &&
  doors?.map(({ from, to }) => (
    <Door
      key={`door ${from}`}
      class={`rack-door ${from > 1 ? 'door-above' : ''}`}
      style={{ gridRow: `${levels - to + 1} / ${levels - from + 2}` }}
      aria-hidden="true"
    >
      <i class="door-top" />
      <i class="door-bottom" />
    </Door>
  ));

/** How wide a small one with nothing on it is, in the size of its letters. */
const SKETCH = 13;

/** A small one with nothing on it. */
export function RackSketch({ size, levels = 4, ...props }: Frame & { size?: string; levels?: number }) {
  const builtIn = props.look === 'built-in';
  const count = builtIn ? levels : 4;
  return (
    <span class={`${frameOf(props)} rack-sketch`} style={{ fontSize: size, '--rows': count }} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <i key={i} class={front(builtIn ? props.doors : undefined, count - i).className} />
      ))}
      {doorsOf(props, count, 'i')}
    </span>
  );
}

/** Something in use or lost still belongs there, but nobody finds it there now. */
const isAway = ({ state, sighting }: Standing) => state === 'in_use' || sighting === 'lost';

const kindOf = ({ type, portable }: Standing) => (!isPlaceType(type) ? 'loose' : portable ? 'tote' : 'fixed');

/**
 * Shelves come first, so that they are the last to be left out, and then bins beside each other. Loose things are
 * smaller, so two of them stand on top of each other.
 */
function columnsOf(things: readonly OnLevel[]): OnLevel[][] {
  const loose = things.filter((thing) => kindOf(thing) === 'loose');
  const pairs = loose.flatMap((_, index) => (index % 2 === 0 ? [loose.slice(index, index + 2)] : []));
  const bins = things.filter((thing) => kindOf(thing) !== 'loose');
  return [...[...bins.filter(isShelf), ...bins.filter((bin) => !isShelf(bin))].map((bin) => [bin]), ...pairs];
}

const hasShelf = ([first]: readonly OnLevel[]) => isShelf(first!);

/** Whether it is the one that is marked, or a shelf with that one on it, however far up. */
const holds = ({ id, rack }: OnLevel, marked: string | undefined): boolean =>
  isSame(id, marked) || (rack?.levels ?? []).some(({ level, things }) => holds(level, marked) || things.some((each) => holds(each, marked)));

/**
 * The columns that there is room for, how many things are left out, and how many columns wide each shelf is, which is
 * as much as the others leave to it. What is marked is never left out.
 */
export function fit(
  things: readonly OnLevel[],
  room: number,
  marked?: string,
  [least, most]: readonly [number, number] = [1, 1],
): { columns: OnLevel[][]; more: number; shelf: number } {
  const all = columnsOf(things);
  const widthOf = (column: OnLevel[]) => (hasShelf(column) ? least : 1);
  let columns = all;
  if (all.reduce((sum, column) => sum + widthOf(column), 0) > room) {
    let left = room - 1;
    columns = all.slice(0, all.findIndex((column) => (left -= widthOf(column)) < 0));
    const wanted = all.find((column) => column.some((thing) => holds(thing, marked)));
    if (wanted && !columns.includes(wanted)) columns.splice(columns.findIndex((column) => !hasShelf(column)), 1, wanted);
  }
  const more = things.length - columns.flat().length;
  const shelves = columns.filter(hasShelf).length;
  const free = room - (more > 0 ? 1 : 0) - (columns.length - shelves);
  return { columns, more, shelf: Math.max(least, Math.min(most, free / shelves)) };
}

interface Size {
  /** From one side to the other, in the size of its letters. */
  wide: number;
  /** The size of its letters in pixels. Everything about a shelf follows it. */
  em: number;
  /** Whether the names of the things on it can be read. */
  isNamed: boolean;
}

/** All in the size of the letters: a column, the posts, and the least and the most that a shelf takes of a level. */
const NAMED = { column: 6.4, posts: 2.6, least: 6.4, most: 14 };
const UNNAMED = { column: 3.5, posts: 2.5, least: 5, most: 10 };

/** A name needs a box of this many pixels, and a shelf on a level has names from this size of its letters. */
const NAME = 64;
const NAMED_FROM = 7;
/** With smaller letters, nobody can tell what is on a level. */
const SEEN_FROM = 1;

/** A shelf on a level is half as large as the one below it, and smaller where it would not be this wide. */
const HALF = 0.5;
const WIDE = 20;

/** Where the first thing stands, and the room between two of them. */
const EDGE = { steel: 1.4, wire: 1.05, 'built-in': 0.4 };
const GAP = 0.35;
const WIDEST = 9.4;

/** How much of the way to the middle everything is moved at the back of a deck. A box is not as deep as the deck. */
const BACK = 0.104;
const BOX = 0.6;

/** The part of the drawing in front of which things stand: a wall is around it, and beside it are the doors. */
const insideOf = ({ look, doors }: Frame, wide: number) => (look !== 'built-in' ? wide : doors?.length ? (wide - 0.5) * 0.89 : wide - 1);

/** How far the back of each column is moved in from its left and its right side, towards the one point in the middle. */
function backOf(widths: (number | undefined)[], more: number, wide: number, look: Look) {
  const free = widths.filter((width) => width === undefined).length;
  const taken = widths.reduce<number>((sum, width) => sum + (width ?? 0), 0);
  const room = wide - 2 * EDGE[look] - (widths.length - 1) * GAP - taken - (more ? 2 : 0);
  const column = Math.min(WIDEST, room / free);
  let left = EDGE[look] + Math.max(0, room - free * WIDEST) / 2;
  return widths.map((width = column) => {
    const from = left;
    left += width + GAP;
    return [(wide / 2 - from) * BACK, (from + width - wide / 2) * BACK] as const;
  });
}

function shelfSize(width: number, { em, isNamed }: Size) {
  const scale = Math.min(HALF, width / WIDE);
  const size: Size = { wide: width / scale, em: em * scale, isNamed: isNamed && em * scale >= NAMED_FROM };
  return { width, scale, size, isSeen: size.em >= SEEN_FROM };
}

type Span = { left: number; width: number };
const overlaps = (a: Span, b: Span) => Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left) > 0.0001;

function positionsOf(things: OnLevel[], minimum: number) {
  const measured = things.flatMap((thing) => {
    const { spot } = thing;
    if (!spot) return [];
    const width = Math.min(1, Math.max(spot.width, minimum));
    const left = Math.max(0, Math.min(spot.left, 1 - width));
    return [{ thing, spot, left, width, stack: spot.stack ?? 0 }];
  });
  const rows: (typeof measured)[] = [];
  const placed = measured.sort((a, b) => a.stack - b.stack || a.spot.left - b.spot.left).map((bin) => {
    let fromBottom = 0;
    for (const [index, row] of rows.entries()) {
      if (row.some((other) => other.stack < bin.stack && overlaps(other.spot, bin.spot))) fromBottom = index + 1;
    }
    while (rows[fromBottom]?.some((other) => overlaps(other, bin))) fromBottom++;
    (rows[fromBottom] ??= []).push(bin);
    return { ...bin, fromBottom };
  });
  return placed.sort((a, b) => a.spot.left - b.spot.left || b.stack - a.stack)
    .map(({ thing, left, width, fromBottom }) => ({ thing, left, span: width, row: rows.length - fromBottom }));
}

/** What is drawn of a level, and how large the shelves on it are. */
function layOut({ level, things }: RackView['levels'][number], size: Size, frame: Frame, marked?: string) {
  const { em, isNamed } = size;
  const { posts, least, most, ...rest } = isNamed ? NAMED : UNNAMED;
  const wide = insideOf(frame, size.wide);
  const column = isNamed ? Math.max(rest.column, NAME / em) : rest.column;
  const room = Math.max(1, wide - 2 * EDGE[frame.look]);
  const placed = positionsOf(things, (isNamed ? 48 / em : 1.5) / room).map(({ thing, left, span, row }) => {
    const position = { gridRow: row, marginLeft: `${100 * left}%`, width: `${100 * span}%` };
    const back = [(0.5 - left) * room * BACK, (left + span - 0.5) * room * BACK] as const;
    return { column: [thing], back, shelf: shelfSize(span * room, size), position };
  });
  const unknown = things.filter((thing) => !thing.spot);
  const { columns, more, shelf } = fit(unknown, Math.max(1, (wide - posts) / column), marked, [least / column, most / column]);
  const nested = shelfSize(shelf * column, size);
  const back = isNamed ? backOf(columns.map((column) => (hasShelf(column) ? nested.width : undefined)), more, wide, frame.look) : [];
  const unplaced = columns.map((column, i) => ({ column, back: back[i], shelf: nested, position: undefined }));
  const isMarked = isSame(level.id, marked) || [...placed, ...unplaced].some(({ column, shelf }) =>
    column.some((each) => (each.rack && shelf.isSeen ? isSame(each.id, marked) : holds(each, marked))));
  return { unplaced, placed, more, isMarked };
}

type Layout = ReturnType<typeof layOut>;

/** Measures the drawing, which decides how much of everything is drawn. */
function useSize<T extends HTMLElement>(isNamed: boolean) {
  const place = useRef<T>(null);
  const [size, setSize] = useState<Size>();
  useLayoutEffect(() => {
    const measure = () => {
      const em = parseFloat(getComputedStyle(place.current!).fontSize);
      const wide = place.current!.clientWidth / em;
      setSize((last) => (last?.em === em && last.wide === wide ? last : { wide, em, isNamed }));
    };
    measure();
    const watching = new ResizeObserver(measure);
    watching.observe(place.current!);
    return () => watching.disconnect();
  }, [isNamed]);
  return { place, size };
}

const boxClass = (thing: Standing, marked?: string) =>
  `box box-${kindOf(thing)} ${isAway(thing) ? 'box-away' : ''} ${isSame(thing.id, marked) ? 'box-marked' : ''}`;

interface DrawingProps {
  rack: RackView;
  /** What names a thing on it, or a level, to find at once. */
  marked?: string | undefined;
}

/** On its own page, everything is a link. On a shelf that stands on a level there, only a tap opens it. In a list, nothing does. */
type Opening = 'link' | 'tap' | 'nothing';

interface OnLevelProps extends Pick<DrawingProps, 'marked'> {
  level: Standing;
  layout: Layout;
  size: Size;
  opening: Opening;
}

/** The top of a box, in units. What it hides of its own side is not drawn. */
const topOf = ([left, right]: readonly [number, number] = [0, 0]) => ({
  '--left': Math.max(0, left * BOX).toFixed(2),
  '--right': Math.max(0, right * BOX).toFixed(2),
});

/** What stands on a level. */
function Things({ level, layout: { unplaced, placed, more }, size, marked, opening }: OnLevelProps) {
  const isPage = opening === 'link';
  const [List, Item] = isPage ? (['ul', 'li'] as const) : (['span', 'span'] as const);
  const Box = opening === 'nothing' ? 'i' : 'a';
  const opened = ({ code }: Standing) =>
    opening === 'nothing' ? {} : { href: `/${code}?in=${level.code}`, ...(opening === 'tap' && { tabIndex: -1 }) };
  const row = (located: boolean) => (
    <List class={`rack-things ${located ? 'rack-placed' : ''}`} {...(isPage && { 'aria-label': `On ${level.name}${located ? '' : ', position unknown'}` })}>
      {(located ? placed : unplaced).map(({ column, back, shelf, position }) => {
        const [first] = column;
        if (hasShelf(column)) {
          const look = `rack-on-level ${isAway(first!) ? 'box-away' : ''} ${isSame(first!.id, marked) ? 'box-marked' : ''}`;
          return (
            <Item key={first!.id} class={look} style={position ?? { flexBasis: `${shelf.width}em` }}>
              {opening !== 'nothing' && (
                <a class="rack-free" {...opened(first!)} {...(isPage && { 'aria-label': describeShelf(first!) })} />
              )}
              <ShelfOnLevel thing={first!} {...shelf} back={back} marked={marked} opening={isPage ? 'tap' : opening} isSigned={isPage || size.isNamed} />
            </Item>
          );
        }
        return (
          <Item key={first!.id} class="rack-column" style={{ ...position, ...(size.isNamed && topOf(back)) }}>
            {column.map((thing) => (
              <DrawingHint key={thing.id} place={thing} opening={opening}>
                <Box
                  class={boxClass(thing, marked)}
                  data-bin-color={thing.binColor}
                  aria-current={isSame(thing.id, marked) ? 'location' : undefined}
                  {...opened(thing)}
                >
                  {size.isNamed && (
                    <span class="box-name" title={[plainText(tagged(thing)), thing.binColor].filter(Boolean).join(', ')}>
                      <Name of={thing} />
                      {thing.binLook ? <span class="unseen">, {thing.binColor} ammo case</span>
                        : thing.binColor && <span class="unseen">, {thing.binColor} bin</span>}
                    </span>
                  )}
                  {thing.organizer && <DrawerSketch rows={thing.organizer} />}
                  {thing.binLook === 'ammo' && <AmmoSketch binColor={thing.binColor} />}
                  {thing.toolbox && <ToolboxSketch toolbox={thing.toolbox} binColor={thing.binColor} />}
                  {thing.grid && <CaseSketch grid={thing.grid} binColor={thing.binColor} />}
                  {thing.split && (
                    <>
                      <SplitSketch split={thing.split} />
                      {size.isNamed && (
                        <span class="unseen">
                          , {thing.split.cuts.length + 1} slots {thing.split.axis === 'deep' ? 'front to back' : 'left to right'}
                        </span>
                      )}
                    </>
                  )}
                  {isSame(thing.id, marked) && (located ? (
                    <svg class="box-pointer" aria-hidden="true" viewBox="0 0 20 16">
                      <path d="M1 1h18L10 15z" stroke="#111516" stroke-width="2" stroke-linejoin="round" />
                    </svg>
                  ) : <span class="box-pointer" aria-hidden="true">?</span>)}
                  <DateBadge thing={thing} mark named={size.isNamed} />
                </Box>
              </DrawingHint>
            ))}
          </Item>
        );
      })}
      {!located && more > 0 &&
        (isPage ? (
          <Item>
            <a class="rack-more" href={`/${level.code}`} aria-label={`${more} more on ${level.name}`}>
              +{more}
            </a>
          </Item>
        ) : (
          <b class="rack-more">+{more}</b>
        ))}
    </List>
  );
  const Load = isPage ? 'div' : 'span';
  return (
    <Load class="rack-load">
      {(unplaced.length > 0 || more > 0) && (
        <Load class="rack-unknown">
          {isPage && <span class="rack-note">Position unknown</span>}
          {row(false)}
        </Load>
      )}
      {placed.length > 0 && row(true)}
    </Load>
  );
}

function datesOn(rack: RackView): string[] {
  return rack.levels.flatMap(({ things }) => things.flatMap((thing) => {
    if (thing.rack) return datesOn(thing.rack);
    const text = dateWarning(thing)?.text ?? dateHint(thing)?.text;
    return text ? [`${thing.name}: ${text}`] : [];
  }));
}

const describeShelf = (thing: OnLevel) => {
  const levels = thing.rack?.levels.length;
  const shelf = levels ? `shelf with ${levels} ${levels === 1 ? 'level' : 'levels'}` : 'shelf';
  return [plainText(tagged(thing)), shelf, describeCount(thing.contentCount), ...(thing.rack ? datesOn(thing.rack) : [])].join(', ');
};

type ShelfOnLevelProps = ReturnType<typeof shelfSize> &
  Pick<OnLevelProps, 'marked' | 'opening'> & { thing: OnLevel; isSigned: boolean; back?: readonly [number, number] | undefined };

/** How far the back of a shelf beside the middle is moved towards it, in the size of its letters. It stays between the posts in front. */
const leanOf = ([left, right]: readonly [number, number] = [0, 0], scale: number) =>
  `${Math.max(-0.7, Math.min(0.7, (left - right) / 4 / scale)).toFixed(2)}em`;

/** A shelf on a level of another one. Where nothing on it could be told apart, a plain one stands in. */
function ShelfOnLevel({ thing, width, scale, size, isSeen, isSigned, back, ...rest }: ShelfOnLevelProps) {
  const { rack, portable } = thing;
  if (!rack || !isSeen) return <RackSketch {...(rack?.shelf ?? { look: 'steel', portable })} levels={rack?.levels.length ?? 4} size={`${width / SKETCH}em`} />;
  return (
    <span
      class={`${frameOf(rack.shelf)} ${size.isNamed ? '' : 'rack-small'}`}
      style={{ fontSize: `${scale}em`, '--lean': leanOf(back, scale) }}
      aria-hidden="true"
    >
      <Levels rack={rack} size={size} {...rest} sign={isSigned ? thing : undefined} />
    </span>
  );
}

/** The levels of a shelf that is only a part of a page. Its name hangs from the highest beam. */
const Levels = ({ rack, size, marked, opening, sign }: DrawingProps & Pick<OnLevelProps, 'size' | 'opening'> & { sign?: Standing | undefined }) => (
  <>
    {rack.levels.map((each, index) => {
      const layout = layOut(each, size, rack.shelf, marked);
      return (
        <span key={each.level.id} class={front(rack.shelf.doors, each.level.tier!, layout.isMarked).className}>
          {sign && index === 0 && (
            <span class="rack-plate">
              <Name of={sign} />
            </span>
          )}
          <Things level={each.level} layout={layout} size={size} marked={marked} opening={opening} />
        </span>
      );
    })}
    {doorsOf(rack.shelf, rack.levels.length, 'i')}
  </>
);

/** The shelf from the front. A box opens the thing, and everything around it the level. */
export function RackDrawing({ rack: { shelf, levels }, marked }: DrawingProps) {
  const { place, size } = useSize<HTMLOListElement>(true);
  const isMeasured = size !== undefined;
  useEffect(() => {
    if (!marked || !isMeasured) return;
    const target = place.current?.querySelector('.box-marked') ?? place.current?.querySelector('.rack-marked');
    target?.scrollIntoView({ block: 'nearest' });
  }, [marked, isMeasured]);
  return (
    <ol class={`${frameOf(shelf)} rack-full`} aria-label={`${shelf.name} from the front`} ref={place}>
      {size &&
        levels.map((each) => {
          const { level, things } = each;
          const layout = layOut(each, size, shelf, marked);
          const { className, name } = front(shelf.doors, level.tier!, layout.isMarked);
          const label = [plainText(tagged(level)), name, describeCount(things.length)].filter(Boolean).join(', ');
          return (
            <li key={level.id} class={className}>
              <a class="rack-free" href={`/${level.code}`} aria-label={label}>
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
                <Things level={level} layout={layout} size={size} marked={marked} opening="link" />
              )}
            </li>
          );
        })}
      {size && doorsOf(shelf, levels.length, 'li')}
    </ol>
  );
}

/** The same without names, for seeing at a glance where there is room, or where to reach. */
function SmallRack({ rack, marked, letters }: DrawingProps & { letters?: string }) {
  const { place, size } = useSize<HTMLSpanElement>(false);
  return (
    <span class={`${frameOf(rack.shelf)} rack-small`} style={{ fontSize: letters }} aria-hidden="true" ref={place}>
      {size && <Levels rack={rack} size={size} marked={marked} opening="nothing" />}
    </span>
  );
}

/** The shelves of a place beside each other. All stand on one floor, however high they are and however long their names. */
export const Racks = ({ racks }: { racks: RackView[] }) => (
  <Section title="Shelves">
    <ul class="racks mt-3 grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-x-[1.1rem] [&_.rack]:max-w-[15rem]">
      {racks.map((rack) => (
        <li key={rack.shelf.id} class="row-span-2 grid min-w-0 grid-rows-subgrid">
          <a class="row-span-2 grid min-w-0 grid-rows-subgrid items-end no-underline" href={`/${rack.shelf.code}`}>
            <SmallRack rack={rack} />
            <span class="mt-1 mb-6 flex flex-wrap items-center gap-x-2 gap-y-1 self-start wrap-anywhere">
              <b>
                <Name of={rack.shelf} />
              </b>
              <span class="unseen">
                {rack.levels.map(({ level, things }) => `${level.name}: ${describeCount(things.length)}`).join(', ')}
                {datesOn(rack).map((text) => `, ${text}`)}
              </span>
            </span>
          </a>
        </li>
      ))}
    </ul>
  </Section>
);

/** How high a small drawing is, in levels with nothing high on them. */
const heightOf = ({ levels }: RackView): number =>
  levels.reduce((sum, { things }) => {
    const rows = [0];
    const height = ({ rack }: OnLevel) => rack ? heightOf(rack) * HALF + 0.35 : 1;
    for (const thing of things) if (!thing.spot) rows[0] = Math.max(rows[0]!, height(thing));
    for (const { thing, row } of positionsOf(things, 0)) rows[row] = Math.max(rows[row] ?? 0, height(thing));
    return sum + Math.max(1, rows.reduce((a, b) => a + b));
  }, 0);

/**
 * How large the letters of the drawing of where to reach are, in rem. However many levels there are, the buttons below
 * it stay in sight, unless that made the level on the highest of several shelves too small to see.
 */
const lettersOf = (rack: RackView, shelvesBelow: number) =>
  Math.min(0.36, Math.max(1.9 / heightOf(rack), (SEEN_FROM / 16) * (1 / HALF) ** shelvesBelow));

/** Where to reach for something that stands on a shelf, also when it is in a bin there. */
export function Reach({ thing, rack }: { thing: Thing; rack: RackView }) {
  const around: PathNode[] = [...thing.path, thing];
  const at = around.map(isTier).lastIndexOf(true);
  const level = around[at];
  if (!level) return null;
  const box = around[at + 1] ?? level;
  const floor = around.findIndex(({ id }) => id === rack.shelf.id);
  const shelves = around.slice(floor, at).filter(isShelf);
  const door = front(shelves.at(-1)?.doors, level.tier!).name;
  return (
    <a class={reach} href={`/${rack.shelf.code}?at=${box.code}`}>
      <SmallRack rack={rack} marked={box.code} letters={`${lettersOf(rack, shelves.length - 1)}rem`} />
      <span>
        <b>
          <Name of={level} />
        </b>
        <small>
          <Name of={shelves.at(-1)!} />
        </small>
        {door && <small>{door === 'Door' ? 'Behind the door' : door}</small>}
        {box.binLook ? <small>{box.binColor} ammo case</small> : box.binColor && <small>{box.binColor} bin</small>}
        <span class="unseen">{datesOn(rack).join(', ')}</span>
        {shelves.length > 1 && (
          <small>
            <Names text={`on ${fullName({ ...around[floor + 1]!, path: [rack.shelf] })}`} />
          </small>
        )}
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
