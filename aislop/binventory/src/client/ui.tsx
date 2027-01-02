import { createContext, type ComponentChildren, type RefObject } from 'preact';
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { isPlaceCode } from '../shared/addresses.js';
import { CASE } from '../shared/cases.js';
import { isSame } from '../shared/codes.js';
import { CASE_SIZE } from '../shared/drawers.js';
import { loanLabel } from '../shared/loans.js';
import { wholeYear } from '../shared/lots.js';
import type { Problem as Refusal } from '../shared/move.js';
import { fullName, nameOfPlace, placedName, plainText, splitTags, tagged } from '../shared/names.js';
import { isGone, isPart, isShelf, isTier, isUsedUp, type ActivityEvent, type PathNode, type Reference, type Thing } from '../shared/types.js';
import { AddToPicks, canAddToPicks } from './add-to-picks.js';
import { DrawerSketch, SplitSketch } from './bin-sketches.js';
import { CaseSketch } from './case.js';
import { DateBadge, DateHint, dateHint, dateWarning } from './date-hint.js';
import { ago, describeCount, describeEvent, describeStock, describeThing, describeType, labelNumbers, numbersForSearch, STATE_NAMES, type LabelNumber } from './format.js';
import { RequestReload, useReloadLoss } from './reload.js';
import { Icon, ThingIcon } from './icons.js';
import { needsReload } from './parts.js';
import { ConfirmButton } from './confirm-button.js';
import { TakeOrStow } from './take-or-stow.js';
import { useTally } from './tally.js';
import { ToolboxSketch } from './toolbox.js';
import { reveal } from './wide/kept-place.js';
import type { ThingHeading } from './wide/order.js';
import { useWide } from './wide/use-wide.js';
import { mayWrite } from './rights.js';

/** The code as it stands on a label, for where the two are compared. */
export const Tag = ({ code }: { code: string }) => (
  <span class={`tag inline-block rounded-sm border-[1.5px] border-on-label px-2 font-condensed text-[0.95rem] leading-[1.35] font-bold tracking-[0.02em] whitespace-nowrap text-on-label ${isPlaceCode(code) ? 'bg-label' : 'bg-white'}`}>{code}</span>
);

/** Shows every tag in a text small and faded. Whatever shows a name goes through here. */
export function Names({ text }: { text: string }) {
  const parts = splitTags(text);
  if (parts.length === 1) return <>{text}</>;
  const endsWithTag = parts.length === 3 && parts[2] === '';
  return (
    <span class={endsWithTag ? 'named named-last' : 'named'}>
      {parts.map((part, index) => part && <span key={index} class={index % 2 === 0 ? 'words' : 'name-tag'}>{part}</span>)}
    </span>
  );
}

/** A name with its tag, as in "Sleepy Walrus#k7f3qx". */
export const Name = ({ of }: { of: Pick<Reference, 'name' | 'code'> }) => <Names text={tagged(of)} />;

/** What a sentence is about, as a link with room for a finger. */
export const NameLink = ({ of }: { of: Pick<Reference, 'name' | 'code'> }) => (
  <a class="name-link relative py-3" href={`/${of.code}`}>
    <Name of={of} />
  </a>
);

const column = (label: LabelNumber[0]) => label === 'Serial' ? 'serial' : label === 'Asset tag' ? 'asset-tag' : 'match';

const Labels = ({ numbers }: { numbers: LabelNumber[] }) => (
  <>
    {numbers.map(([label, value]) => (
      <small key={label} class={`number number-${column(label)} min-w-0 wrap-anywhere`} title={value}>
        <span class={label === 'Barcode' || label === 'Old code' ? undefined : 'column-label'}>{label} </span>
        <b class="text-ink">{value}</b>
      </small>
    ))}
  </>
);

/** What stands on the thing itself. It tells things with the same name apart. */
export const Numbers = ({ thing }: { thing: Pick<Thing, 'code' | 'serialNumber' | 'assetTag'> }) => (
  <>
    <Tag code={thing.code} />
    <Labels numbers={labelNumbers(thing)} />
  </>
);

export const Mobility = ({ portable }: { portable: boolean }) => (
  <span class="mobility inline-flex items-center gap-1 text-sm text-quiet [&>.icon]:size-4">
    <Icon name={portable ? 'portable' : 'stationary'} />
    {portable ? 'Portable' : 'Stationary'}
  </span>
);

export const isPlace = (node: Pick<PathNode, 'type'>) => node.type === 'location' || node.type === 'bin';

/** The drawing starts right of the edge of its box, the more so the pin. */
const PathStep = ({ node }: { node: PathNode }) => (
  <>
    {isPlace(node) && !isPart(node) && (node.binColor || node.binLook ? <ThingIcon thing={node} /> :
      <span class={node.portable ? '-ml-0.5' : '-ml-1'}><Icon name={node.portable ? 'portable' : 'stationary'} label={node.portable ? 'portable' : 'stationary'} /></span>)}
    {node.elevation && <b>{node.elevation} </b>}
    {node.slot && node.name !== node.slot && `${node.slot}: `}
    {node.compartment && `${node.compartment}: `}
    <Name of={node} />
    {node.sighting !== 'seen' && <em> ({node.sighting})</em>}
  </>
);

interface PathProps {
  path: PathNode[];
  /** Of the last place, which is a case then. */
  compartment?: string | undefined;
  links?: boolean;
  isLast?: boolean;
}

const arrow = "not-last:after:content-['›']";
const pathLook = 'path text-[0.925rem] text-quiet [&_.icon]:mr-1 [&_.icon]:size-[0.85rem] [&_.icon]:align-[-0.08rem]';

export const Path = ({ path, compartment, links = false, isLast = false }: PathProps) => (
  <ol class={`${pathLook} flex flex-wrap gap-y-0.5 wrap-anywhere`} aria-label={isLast ? 'Where it was last' : 'Where it is'}>
    {isLast && <li class="mr-1">Last in</li>}
    {path.map((node, index) => {
      /** It belongs to the case before it, so the two are never on different lines. */
      const spot = index === path.length - 1 && compartment;
      return (
        <li key={node.id} class={`not-last:after:mx-[0.4rem] ${arrow} ${spot ? 'flex items-center *:shrink-0 [&>:is(a,.named)]:min-w-0 [&>:is(a,.named)]:shrink' : ''}`}>
          {links ? <a class="inline-block py-[0.35rem]" href={`/${node.code}`}><PathStep node={node} /></a> : <PathStep node={node} />}
          {spot && <b class="before:mx-[0.4rem] before:font-normal before:content-['›']">{spot}</b>}
        </li>
      );
    })}
  </ol>
);

const describeNode = (node: PathNode) =>
  [node.elevation, node.slot && node.name !== node.slot && `${node.slot}:`, node.compartment && `${node.compartment}:`, tagged(node), node.sighting !== 'seen' && `(${node.sighting})`].filter(Boolean).join(' ');

export function SlotLinks({ contents, action }: { contents: Thing[]; action: 'stow' | 'count' }) {
  const drawers = contents.filter((thing) => thing.drawer);
  const kind = drawers[0]?.drawerSize === CASE_SIZE ? 'case' : 'drawer';
  if (drawers.length) return (
    <details>
      <summary>{action === 'stow' ? `Stow in a ${kind}` : `Count a ${kind}`}</summary>
      <ThingList things={drawers} showPath={false} open={(bin) => `/${action}/${bin.code}`} />
    </details>
  );
  const slots = contents.filter((thing) => thing.slot);
  if (!slots.length) return null;
  return (
    <>
      <p>{action === 'stow' ? 'Stow loose in the bin below, or choose a slot:' : 'Count loose things below, or count a slot:'}</p>
      <div class="buttons">
        {slots.map((slot) => <a key={slot.id} class="button" href={`/${action}/${slot.code}`}><Name of={slot} /></a>)}
      </div>
    </>
  );
}

/** The compartment that something lies in, where the case around it goes without saying. */
export const Spot = ({ of: { compartment } }: { of: Pick<Thing, 'compartment'> }) => (compartment ? <b class="elevation">{compartment}</b> : null);

const lastPlace = ({ path }: Thing) => `Last in ${nameOfPlace(path)}`;

const noPlace = (thing: Thing) => {
  if (['sold', 'given_away', 'thrown_out'].includes(thing.state)) return STATE_NAMES[thing.state];
  return isPlace(thing) ? 'On its own' : 'No location recorded';
};

function ShelfMarker({ shelf, level, spot }: { shelf: PathNode; level: number; spot: Thing['rackMark'] }) {
  const count = shelf.levelCount;
  if (!count || level > count) return null;
  const builtIn = shelf.look === 'built-in';
  const step = Math.min(9, 30 / count);
  const height = step * count;
  const y = 2 + (count - level) * step;
  const width = spot && Math.max(3, 20 * spot.width);
  const thickness = Math.min(step, Math.max(1.5, step * .42));
  return (
    <svg class="shelf-marker max-h-8 w-[1.45rem] flex-none text-quiet" role="img" aria-label={`Level ${level} of ${count}`} viewBox={`0 0 24 ${height + 4}`}>
      <rect x="2" width="20" y={y} height={step} fill="var(--label)" opacity={spot ? .22 : 1} />
      {spot && width && <rect class="shelf-spot" x={2 + Math.min(20 - width, 20 * spot.left)} width={width}
        y={y + (step - thickness) * (1 - (spot.stack ?? 0))} height={thickness} fill="var(--label)" />}
      <g stroke="currentColor" fill="none">
        {builtIn ? <rect x="1" y="1" width="22" height={height + 2} stroke-width="2" /> :
          <path d={`M2 0v${height + 4}M22 0v${height + 4}`} stroke-width="2" />}
        {Array.from({ length: count }, (_, i) => (
          <path key={i} d={`M2 ${2 + (i + 1) * step}h20`} stroke-width={Math.min(1.4, step * 0.3)} />
        ))}
        {builtIn && shelf.doors?.map(({ from, to }) => (
          <path key={from} d={`M18 ${2 + (count - to) * step}v${(to - from + 1) * step}`} />
        ))}
      </g>
    </svg>
  );
}

function PlaceMarker({ owner, child }: { owner: PathNode; child: PathNode | undefined }) {
  const { organizer, toolbox, grid, split, binColor } = owner;
  const place = child?.drawer;
  const label = organizer ? (place ? `Drawer ${place}` : 'Drawer organizer')
    : toolbox ? (place ? `Case ${place}` : 'Toolbox') : child?.compartment ?? child?.slot;
  return (
    <span class="place-marker grid w-[1.625rem] flex-none items-center text-[0.32rem]" role="img" aria-label={label}>
      {organizer && <DrawerSketch rows={organizer} place={place} />}
      {toolbox && <ToolboxSketch toolbox={toolbox} binColor={binColor} place={place} />}
      {grid && <CaseSketch grid={grid} binColor={binColor} marked={child?.compartment} />}
      {split && <SplitSketch split={split} marked={child?.slot} />}
    </span>
  );
}

const cell = 'search-cell flex-none font-semibold';
const routeLine = 'flex min-w-0 items-center';

function SearchPath({ thing }: { thing: Thing }) {
  const { compartment } = thing;
  const room = thing.path.map((node) => node.type).lastIndexOf('location');
  const path = thing.path.slice(Math.max(room, 0));
  const route = [...path, thing];
  const at = route.map(isTier).lastIndexOf(true);
  const shelf = path[at - 1];
  const level = route[at];
  const mark = level ? -1 : route.map((node, i) => Boolean(node.organizer || node.toolbox ||
    (node.grid && route[i + 1]?.compartment) || (node.split && route[i + 1]?.slot))).lastIndexOf(true);
  const owner = route[mark];
  const middle = Math.ceil(path.length / 2);
  const split = path[middle]?.slot ? middle - 1 : middle > 1 ? middle : 0;
  const lines: PathNode[][] = [];
  for (const [i, node] of path.entries()) {
    if (i === 0 || (level ? isTier(path[i - 1]!) : i === split)) lines.push([]);
    lines.at(-1)!.push(node);
  }
  const last = isUsedUp(thing);
  const title = [...thing.path.map(describeNode), compartment].filter(Boolean).join(' › ');
  return (
    <span class={`${pathLook} search-path flex min-w-0 items-center gap-2 font-condensed leading-[1.3] whitespace-nowrap`} title={plainText(title)}>
      {shelf && level && <ShelfMarker shelf={shelf} level={level.tier!} spot={thing.rackMark} />}
      {owner && <PlaceMarker owner={owner} child={route[mark + 1]} />}
      <span class="directions min-w-0">
        {lines.map((line, index) => (
          <ol key={index} class={routeLine}>
            {line.map((node, i) => (
              <li key={node.id} class={`${routeLine} not-last:after:mx-1 ${arrow} [&>:not(.icon)+*]:ml-1 ${isTier(node) ? 'shrink-0 font-semibold has-[>span+.words]:shrink' : isShelf(node) ? '[&>.words]:whitespace-normal [&>.words]:wrap-anywhere' : level ? 'shrink-100' : i > 0 ? 'not-last:shrink-4' : ''}`}>
                {last && node === path.at(-1) && <span class="flex-none font-semibold">Last in </span>}
                {node.binColor && !node.slot && !(node.organizer && node === owner) && <>
                  {!node.organizer && node !== owner && <ThingIcon thing={node} decorative />}
                  <span class="flex-none">{node.binColor} </span>
                </>}
                {node.elevation && <span class="flex-none">{node.elevation} </span>}
                {node.compartment && <b class={cell}>{node.compartment} </b>}
                {node.slot && node.name !== node.slot && <b class={cell}>{node.slot} </b>}
                {node.drawer && <b class={cell}>{node.grid && `${CASE} `}{node.drawer}{node.grid && node.name !== CASE && ':'} </b>}
                {isTier(node) && node.name !== `Level ${node.tier}` && <span class="flex-none">Level {node.tier}: </span>}
                {!(node.grid && node.drawer && node.name === CASE) &&
                  <span class={`words overflow-hidden text-ellipsis ${node.slot && node.name === node.slot ? cell : ''}`}>{node.name}</span>}
                {node.sighting !== 'seen' && <em class="flex-none"> ({node.sighting})</em>}
              </li>
            ))}
            {index === lines.length - 1 && compartment && <li class={`${cell} flex items-center`}>{compartment}</li>}
          </ol>
        ))}
      </span>
    </span>
  );
}

export const Whereabouts = ({ thing, links = false, searchResult = false }: { thing: Thing; links?: boolean; searchResult?: boolean }) =>
  thing.loan ? <p class={`${pathLook} loan-label`}>{loanLabel(thing.loan)}</p> :
  searchResult && thing.path.length ? <SearchPath thing={thing} /> :
  isUsedUp(thing) && thing.path.length > 0 ? (links ? <Path path={thing.path} links isLast /> : <p class={pathLook}><Names text={lastPlace(thing)} /></p>) :
  thing.path.length > 0 ? <Path path={thing.path} compartment={thing.compartment} links={links} /> : <p class={pathLook}>{noPlace(thing)}</p>;

function Stock({ thing }: { thing: Thing }) {
  const stock = describeStock(thing);
  const short = !thing.loan && (thing.quantity === 0 || thing.level === 'low' || thing.level === 'out');
  return stock && <span class={`badge ${short ? 'badge-warn' : ''}`}>{stock}</span>;
}

export function Badges({ thing, mobility = true, stock = true, notes = true }: { thing: Thing; mobility?: boolean; stock?: boolean; notes?: boolean }) {
  return (
    <>
      {notes && thing.notes?.some((note) => note.critical) && <span class="badge badge-bad">Critical</span>}
      {mobility && isPlace(thing) && !isPart(thing) && <Mobility portable={thing.portable} />}
      {stock && <Stock thing={thing} />}
      <DateBadge thing={thing} />
      {thing.state !== 'stored' && !isUsedUp(thing) && <span class="badge">{STATE_NAMES[thing.state]}</span>}
      {thing.sighting !== 'seen' && !isUsedUp(thing) && (
        <span class={`badge ${thing.sighting === 'lost' ? 'badge-bad' : 'badge-warn'}`}>
          {thing.sighting === 'lost' ? 'Lost' : 'Unverified'}
        </span>
      )}
    </>
  );
}

/** Rows of one line with columns on a wide screen. Where that does not fit, they are the rows of the phone. */
export interface DenseRows {
  heading?: ThingHeading;
  open: (thing: Thing) => string;
  /** The code of the opened thing, from the address. */
  opened?: string | null;
  lookInside?: (thing: Thing) => string;
  date?: 'seen' | 'counted';
  /** The ID of the one row that Tab stops at. The arrow keys reach the others. */
  tabStop?: string | undefined;
}

interface RowProps {
  thing: Thing;
  beside?: ComponentChildren;
  searchResult?: boolean;
  previous?: Thing | undefined;
  showPath?: boolean;
  showNumbers?: boolean;
  numbers?: LabelNumber[] | undefined;
  note?: string | undefined;
  problem?: Refusal | null;
  onChoose?: (thing: Thing) => void;
  confirmChoice?: string | undefined;
  onAbortChoice?: (() => void) | undefined;
  /** Turns on that things can go into this asset, and chooses it. */
  onAllow?: (thing: Thing) => void;
  /** The address of the thing, with the list it is opened from. */
  open?: ((thing: Thing) => string) | undefined;
  isOpened?: boolean;
  dense?: DenseRows;
  /** Puts Take and Stow beside each consumable that is counted. */
  canTake?: boolean;
  canPick?: boolean;
}

/** The path on one line. When it does not fit, the outer places are left out and the closest one stays. */
function ShortPath({ thing }: { thing: Thing }) {
  const names = thing.path.length === 0 ? [noPlace(thing)] : isUsedUp(thing) ? [lastPlace(thing)] : [...thing.path.map(describeNode), ...(thing.compartment ? [thing.compartment] : [])];
  return (
    <span class="row-path" title={plainText(names.join(' › '))}>
      <span class="unseen">{plainText(names.join(', '))}</span>
      {[...names].reverse().map((name, index) => (
        <span key={index} aria-hidden="true">
          <Names text={name} />
        </span>
      ))}
    </span>
  );
}

const When = ({ time }: { time: number | null }) =>
  time === null ? 'Never' : <time title={new Date(time).toLocaleString()}>{ago(time)}</time>;

/** An asset is always one. What is inside it is not its quantity. */
const Quantity = ({ thing, isInsideShown }: { thing: Thing; isInsideShown: boolean }) => {
  const inside = isInsideShown ? 0 : thing.contentCount;
  if (thing.type !== 'asset') return inside > 0 ? <>{inside}</> : <Stock thing={thing} />;
  return (
    <>
      1{inside > 0 && <small> {inside} inside</small>}
    </>
  );
};

const Stored = () => (
  <span class="stored items-baseline! align-baseline! [&>.icon]:self-center">
    <Icon name="check" />
    {STATE_NAMES.stored}
  </span>
);

function RowKind({ thing, showType, inTitle }: { thing: Thing; showType?: boolean; inTitle?: boolean }) {
  const kind = thing.food ? 'Food' : thing.oneOffKind;
  const room = inTitle ? 'ml-2 max-w-[35%] flex-none font-normal' : 'max-w-[min(32vw,10rem)]';
  return kind ? <small class={`row-kind inline-block truncate ${room}`}>{kind}</small> : showType && <small>{describeType(thing)}</small>;
}

interface DenseRowProps {
  thing: Thing;
  searchResult?: boolean | undefined;
  showPath: boolean;
  dense: DenseRows;
  beside: ComponentChildren;
  numbers: LabelNumber[];
}

function DenseRow({ thing, showPath, dense, beside, numbers, searchResult }: DenseRowProps) {
  const title = dense.date === 'counted' && dense.opened && isTier(thing) ? fullName(thing) : tagged(thing);
  const loan = thing.loan && loanLabel(thing.loan);
  const hint = dateHint(thing);
  const status = (
    <span class="row-status">
      {!hint && !loan && !thing.notes?.some((note) => note.critical) && !isPlace(thing) && !isUsedUp(thing) && thing.state === 'stored' && thing.sighting === 'seen' && <Stored />}
      <Badges thing={thing} mobility={false} stock={false} />
      {hint && <a class="date-hint" href={hint.href} aria-label={hint.label}>{hint.text}</a>}
    </span>
  );
  return (
    <li>
      <a
        class="row"
        href={dense.open(thing)}
        tabIndex={dense.tabStop === thing.id ? 0 : -1}
        aria-current={isSame(dense.opened, thing.id) ? 'true' : undefined}
      >
        <span class="row-name">
          <span class="row-title" title={plainText(title)}>
            <ThingIcon thing={thing} />
            {!showPath && <Spot of={thing} />}
            {thing.elevation && <b class="elevation">{thing.elevation}</b>}
            <Names text={title} />
            <RowKind thing={thing} inTitle />
          </span>
          {numbers.length > 0 && <span class="row-numbers"><Labels numbers={numbers} /></span>}
        </span>
        {showPath && !loan && (searchResult && thing.path.length ? <SearchPath thing={thing} /> : <ShortPath thing={thing} />)}
        {loan && <span class="row-loan" title={loan}>{loan}</span>}
        <span class="row-stock">
          <Quantity thing={thing} isInsideShown={dense.lookInside !== undefined} />
        </span>
        {!hint && status}
        <span class="row-date">
          <When time={dense.date === 'counted' ? thing.lastCountedAt : thing.lastSeenAt} />
        </span>
      </a>
      {thing.contentCount > 0 && dense.lookInside && (
        <a
          class={`row-inside ${thing.type === 'asset' ? 'row-inside-one' : ''}`}
          href={dense.lookInside(thing)}
          tabIndex={-1}
          aria-label={`Show what is in ${thing.name}`}
        >
          {thing.contentCount} inside
          <Icon name="chevron" />
        </a>
      )}
      {hint && status}
      {beside}
    </li>
  );
}

function CountedRow(props: RowProps) {
  const { thing, tally } = useTally(props.thing);
  return <PlainRow {...props} thing={thing} beside={<TakeOrStow thing={thing} tally={tally} />} />;
}

export const closeHeading = (text?: string, previous?: string) => text && text !== previous && (
  <li class="px-4 py-2 text-sm wrap-anywhere text-quiet"><span class="col-span-full" role="status">Showing results for <b>{text}</b></span></li>
);

export function ThingRow({ canTake, previous, ...props }: RowProps) {
  const { thing } = props;
  return (
    <>
      {props.searchResult && closeHeading(thing.closeMatch, previous?.closeMatch)}
      {canTake && !thing.loan && thing.type === 'consumable' && thing.quantity !== null && !isGone(thing.state)
        ? <CountedRow {...props} />
        : <PlainRow {...props} />}
    </>
  );
}

const belowRow = 'block pr-4 pb-3 pl-12';

function PlainRow(props: RowProps) {
  const { thing, showPath = true, showNumbers, numbers = [], note, problem, onChoose, onAllow, open, isOpened, dense } = props;
  const beside = props.canPick && canAddToPicks(thing) ? (
    <div class="row-picks grid grid-cols-[auto_auto] items-center pr-1">
      {props.beside}
      <AddToPicks things={[thing]} compact />
    </div>
  ) : props.beside;
  if (dense) return <DenseRow thing={thing} showPath={showPath} dense={dense} beside={beside} numbers={numbers} searchResult={props.searchResult} />;
  const showKind = onChoose && !isPart(thing) && (!props.numbers || isPlace(thing) || (thing.type === 'asset' && !numbers.length));
  const body = (
    <>
      <ThingIcon thing={thing} />
      <span class="row-main">
        <span class="row-title">
          {!showPath && <Spot of={thing} />}
          {thing.elevation && <b class="elevation">{thing.elevation}</b>}
          {showNumbers ? placedName(thing) : <Name of={thing} />}
        </span>
        {(showPath || thing.loan) && <Whereabouts thing={thing} searchResult={!!props.searchResult} />}
        <span class="row-meta">
          {showNumbers && <Numbers thing={thing} />}
          {numbers.length > 0 && <Labels numbers={numbers} />}
          <RowKind thing={thing} showType={showKind} />
          <Badges thing={thing} mobility={!onChoose} />
          {isPart(thing) && <small>{describeCount(thing.contentCount)}</small>}
          {note && <small><Names text={note} /></small>}
        </span>
        {problem && (
          <span class="row-problem mt-1 block font-semibold text-warn">
            <Names text={problem.text} />
          </span>
        )}
      </span>
      {!problem && !beside && <Icon name="chevron" />}
    </>
  );
  return (
    <li class={beside ? 'row-counted grid grid-cols-[minmax(0,1fr)_max-content] items-center' : undefined}>
      {onChoose ? (
        <>
          <ConfirmButton
            question={props.confirmChoice}
            onAbort={props.onAbortChoice}
            class="row"
            aria-label={plainText(
              [describeThing(thing), dateWarning(thing)?.text, ...numbers.map((number) => number.join(' ')), note, problem && `Unavailable: ${problem.text}`]
                .filter(Boolean)
                .join('. '),
            )}
            aria-disabled={problem ? 'true' : undefined}
            onClick={() => problem || onChoose(thing)}
          >
            {body}
          </ConfirmButton>
          {problem && thing.loan ? (
            <a class={belowRow} href={`/${thing.loan.root.code}`}>It is back</a>
          ) : problem?.open && (
            <a class={belowRow} href={`/${problem.open}${mayWrite() ? '/edit' : ''}`}>
              {problem.open === thing.code ? 'Open it' : `Open the ${thing.slot ? 'bin' : 'shelf'}`}
            </a>
          )}
          {onAllow && problem?.allow === thing.code && (
            <div class={belowRow}>
              <button type="button" aria-label={`Allow it for ${thing.name}`} onClick={() => onAllow(thing)}>
                Allow it
              </button>
            </div>
          )}
        </>
      ) : (
        <a class="row" href={open ? open(thing) : `/${thing.code}`} aria-current={isOpened ? 'true' : undefined}>
          {body}
        </a>
      )}
      <DateHint place={thing} />
      {beside}
    </li>
  );
}

interface HeadProps {
  showPath: boolean;
  dense: DenseRows;
  columns: Set<string>;
}

const DenseHead = ({ showPath, dense, columns }: HeadProps) => {
  const heading = dense.heading ?? ((name) => name);
  return (
    <li class="rows-head" aria-hidden={!dense.heading || undefined}>
      <span class="row-name">
        <span class="row-title">{heading('Name')}</span>
        {columns.size > 0 && (
          <span class="row-numbers">
            {columns.has('serial') && <span class="number-serial">{heading('Serial')}</span>}
            {columns.has('asset-tag') && <span class="number-asset-tag">{heading('Asset tag')}</span>}
            {columns.has('match') && <span class="number-match">Match</span>}
          </span>
        )}
      </span>
      {showPath && <span class="row-path">{heading('Where')}</span>}
      <span class="row-stock">{heading('Qty')}</span>
      <span class="row-status">{heading('Status')}</span>
      <span class="row-date">{dense.date === 'counted' ? 'Last counted' : heading('Last seen')}</span>
    </li>
  );
};

interface ListProps extends Omit<RowProps, 'thing' | 'isOpened' | 'numbers'> {
  things: Thing[];
  query?: string;
}

export function ThingList({ things, dense, showPath = true, showNumbers, onChoose, open, canTake, query, searchResult = !!query }: ListProps) {
  const isWide = useWide();
  const numbers = query ? numbersForSearch(query) : undefined;
  if (!dense || !isWide) {
    return (
      <ul class={query ? 'rows rows-search' : canTake ? 'rows rows-inside' : 'rows'}>
        {things.map((thing, index) => (
          <ThingRow
            key={thing.id}
            thing={thing}
            previous={things[index - 1]}
            searchResult={searchResult}
            showPath={showPath}
            showNumbers={showNumbers}
            numbers={numbers?.(thing)}
            onChoose={onChoose}
            open={open ?? dense?.open}
            isOpened={isSame(dense?.opened, thing.id)}
            canTake={canTake}
            canPick={!!query}
          />
        ))}
      </ul>
    );
  }
  const { opened, date } = dense;
  const tabStop = (things.find((thing) => isSame(opened, thing.id)) ?? things[0])?.id;
  const labels = numbers ? things.map(numbers) : !showPath ? things.map(labelNumbers) : [];
  const columns = new Set(labels.flatMap((row) => row.map(([label]) => column(label))));
  return (
    <ul class={`rows rows-dense rows-${date ?? 'seen'} ${query ? 'rows-search' : showPath ? '' : 'rows-one-place'}`}>
      <DenseHead showPath={showPath} dense={dense} columns={columns} />
      {things.map((thing, index) => (
        <ThingRow key={thing.id} thing={thing} previous={things[index - 1]} searchResult={searchResult} showPath={showPath} dense={{ ...dense, tabStop }} canTake={canTake} canPick={!!query} numbers={labels[index]} />
      ))}
    </ul>
  );
}

export const Notice = ({ tone, children }: { tone: 'good' | 'warn' | 'bad'; children: ComponentChildren }) => (
  <div class={`notice notice-${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>
    {children}
  </div>
);

export function ReloadButton() {
  const reload = useContext(RequestReload);
  return <button type="button" onClick={() => reload(false)}>Reload</button>;
}

export function Problem({ text, reveal = false }: { text: string | undefined; reveal?: boolean }) {
  const message = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (reveal && text) message.current?.scrollIntoView({ block: 'center' });
  }, [reveal, text]);
  return text ? (
    <Notice tone="bad">
      <p ref={message}>
        <Names text={text} />
      </p>
      {needsReload(text) && <ReloadButton />}
    </Notice>
  ) : null;
}

export const PendingPage = ({ error }: { error: string | undefined }) => (
  <main>{error ? <Problem text={error} /> : <p role="status">Loading…</p>}</main>
);

export const Section = ({ title, action, children }: { title: string; action?: ComponentChildren; children: ComponentChildren }) => (
  <section>
    <header class="section-head">
      <h2>{title}</h2>
      {action}
    </header>
    {children}
  </section>
);

export function DateInput({ value, onChange }: { value: string; onChange: (date: string) => void }) {
  const [typed, setTyped] = useState<string>();
  return (
    <input
      type="date"
      autocomplete="off"
      value={typed ?? value}
      onInput={(event) => {
        const date = event.currentTarget.value;
        setTyped(date);
        onChange(wholeYear(date));
      }}
      onBlur={() => setTyped(undefined)}
    />
  );
}

export const Field = ({ label, hint, children }: { label: string; hint?: string; children: ComponentChildren }) => (
  <label class="field">
    <span>{label}</span>
    {children}
    {hint && <small>{hint}</small>}
  </label>
);

export type Fact = readonly [label: string, value: ComponentChildren];

/** Leaves out the facts that are not known. */
export function Facts({ facts }: { facts: readonly Fact[] }) {
  const known = facts.filter(([, value]) => value);
  if (known.length === 0) return null;
  return (
    <dl class="facts mt-6 border-t border-line">
      {known.map(([label, value], index) => (
        <div key={index} class="grid grid-cols-[8rem_1fr] gap-3 border-b border-line py-[0.55rem]">
          <dt class="text-quiet">{label}</dt>
          <dd class="m-0 wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export type Decision = 'yes' | 'no';

interface Question {
  key: string;
  label: string;
  value: string;
  crop?: string | undefined;
  note?: string | undefined;
  check?: boolean | undefined;
  /** What a "Yes" would do besides. */
  warning?: string;
  /** What the value is taken for, and what else it can be, each with its name. */
  kind?: string;
  kinds?: readonly (readonly [string, string])[];
}

interface QuestionsProps<T extends Question> {
  questions: readonly T[];
  decisions: Record<string, Decision>;
  /** Null takes the last answer back. */
  onDecide: (question: T, decision: Decision | null) => void;
  onKind?: (question: T, kind: string) => void;
}

/** A closed list changes with every arrow, and with every letter of a scan. Here nothing changes before it is open. */
function openFirst(event: KeyboardEvent & { currentTarget: HTMLSelectElement }) {
  const { key, currentTarget: list } = event;
  if (event.ctrlKey || event.metaKey || event.altKey || !('showPicker' in list) || ['Tab', 'Escape', ' '].includes(key)) return;
  if (key.length > 1 && !/^(Arrow|Page|Home|End|Enter)/.test(key)) return;
  event.preventDefault();
  if (key.length > 1) list.showPicker();
}

/** Says what a value is. A tap offers what else it can be. */
const Kind = ({ question: { label, value, kind, kinds = [] }, onKind }: { question: Question; onKind: (kind: string) => void }) => (
  <small class="relative flex flex-wrap items-center gap-0.5 justify-self-start text-ink has-focus-visible:outline-[3px] has-focus-visible:outline-offset-2 has-focus-visible:outline-ink [&>.icon]:size-[0.9rem] [&>.icon]:rotate-90">
    <span aria-hidden="true">{label}</span>
    <Icon name="chevron" />
    {/* It lies over the text without being seen, and is large enough for a finger. An iPhone zooms in on smaller letters. */}
    <select class="absolute -top-[0.6rem] -left-2 h-touch min-h-0 w-[calc(100%+1rem)] cursor-pointer p-0 text-base opacity-0 pointer-fine:h-[calc(100%+0.6rem)]" aria-label={`What is ${value}?`} value={kind} onKeyDown={openFirst} onChange={(event) => onKind(event.currentTarget.value)}>
      {kinds.map(([each, name]) => (
        <option key={each} value={each}>
          {name}
        </option>
      ))}
    </select>
  </small>
);

const toCheck = 'font-semibold text-warn';

/** What was found, with a Yes and a No for each value. */
export const Questions = <T extends Question>({ questions, decisions, onDecide, onKind }: QuestionsProps<T>) => (
  <ul class="proposals mt-4" aria-label="Is this right?">
    {questions.map((question, index) => {
      const { key, label, value, note, check, warning, kinds, crop } = question;
      const previous = questions[index - 1];
      const sameStamp = crop && previous?.crop === crop;
      const decision = decisions[key];
      return (
        <li key={key} class={`items-center gap-2 border-t border-line py-[0.6rem] ${crop && !sameStamp ? 'grid grid-cols-[minmax(0,1fr)_auto_auto]' : 'flex'} ${decision ? `decided-${decision}` : ''}`}>
          {crop && !sameStamp && <img class="col-span-full max-h-[7rem] w-full rounded-sm bg-fill object-contain" src={crop} alt="Date stamp on the package" />}
          <span class="grid min-w-0 flex-1 wrap-anywhere">
            {kinds && onKind ? <Kind question={question} onKind={(kind) => onKind(question, kind)} /> : <small>{label}</small>}
            <b class={`whitespace-pre-line ${decision === 'no' ? 'text-quiet line-through' : ''}`}>{value}</b>
            {note && !(sameStamp && previous.note === note) && <small class={check ? toCheck : undefined}>{note}</small>}
            {warning && <small class={toCheck}>{warning}</small>}
          </span>
          {(['yes', 'no'] as const).map((wanted) => (
            <button
              key={wanted}
              type="button"
              class="min-w-[3.25rem] px-2"
              aria-pressed={decision === wanted}
              aria-label={`${wanted === 'yes' ? 'Yes' : 'No'}, ${label} ${value}`}
              onClick={() => onDecide(question, decision === wanted ? null : wanted)}
            >
              {wanted === 'yes' ? 'Yes' : 'No'}
            </button>
          ))}
        </li>
      );
    })}
  </ul>
);

/** A checkbox on its own, as high as two lines of small text. */
export const tick = 'm-0 size-6 min-h-0! accent-ink';

/** One thing in a list of what has arrived. */
export const arrival = 'flex items-center justify-between gap-3 border-t border-line py-[0.6rem] [&>a]:min-w-0 [&>a]:wrap-anywhere [&_small]:block';

export const Arrived = ({ received, quantity }: { received: number; quantity: number }) => (
  <span class="flex items-center gap-2 text-sm whitespace-nowrap text-quiet">
    <progress class="h-2 w-[6rem] accent-good" max={quantity} value={received} aria-hidden="true" />
    {received} of {quantity} arrived
  </span>
);

interface ChoiceProps<T extends string> {
  label: string;
  value: T;
  options: readonly (readonly [T, ComponentChildren])[];
  onChange: (value: T) => void;
}

export function Choice<T extends string>({ label, value, options, onChange }: ChoiceProps<T>) {
  const group = useId();
  return (
    <fieldset class="choice">
      <legend>{label}</legend>
      <div>
        {options.map(([option, text]) => (
          <label key={option}>
            <input type="radio" name={group} checked={option === value} onChange={() => onChange(option)} />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

interface StepperProps {
  value: number;
  onChange: (value: number) => void;
  label: string;
  most?: number;
}

export function Stepper({ value, onChange, label, most = Infinity }: StepperProps) {
  /** What stands in the field while someone types, which can be empty for a moment. */
  const [typed, setTyped] = useState<string>();
  const change = (next: number) => onChange(Math.min(most, Math.max(1, next)));
  return (
    <div class="stepper">
      <button type="button" aria-label={`Less ${label}`} onClick={() => change(value - 1)}>
        −
      </button>
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={most === Infinity ? undefined : most}
        aria-label={label}
        value={typed ?? value}
        onInput={(event) => {
          setTyped(event.currentTarget.value);
          change(Math.round(Number(event.currentTarget.value)) || 1);
        }}
        onBlur={() => setTyped(undefined)}
      />
      <button type="button" aria-label={`More ${label}`} onClick={() => change(value + 1)}>
        +
      </button>
    </div>
  );
}

interface HistoryProps {
  events: ActivityEvent[];
  /** The ID of the thing whose page this is on. */
  about?: string;
  open?: (code: string) => string;
  opened?: string | null;
}

export const History = ({ events, about, open = (code) => `/${code}`, opened }: HistoryProps) => (
  <ol class="history">
    {events.map((event) => (
      <li key={event.id} class="border-b border-line py-[0.65rem] wrap-anywhere">
        {'subject' in event && !event.changes && (event.exists ? (
          <a class="block font-semibold" href={`/${event.subject}s/${event.subjectId}`}>{event.title}</a>
        ) : <strong class="block">{event.title}</strong>)}
        {'thing' in event && event.thing.id !== about && (
          <a class="block font-semibold" href={open(event.thing.code)} aria-current={isSame(event.thing.id, opened) ? 'true' : undefined}>
            <Name of={event.thing} />
          </a>
        )}
        <span class="block">
          <Names text={describeEvent(event)} />
        </span>
        <small class="block" title={new Date(event.at).toLocaleString()}>
          <time>{ago(event.at)}</time> <b class="font-normal">by {event.actor}</b>
        </small>
      </li>
    ))}
  </ol>
);

interface Entry {
  field: RefObject<HTMLInputElement | null>;
  text: string;
  onText: (text: string) => void;
  onEnter: (text: string) => void;
  onClear?: (() => void) | undefined;
}

export const PickerEntry = createContext<Entry | null>(null);

interface CodeEntryProps {
  label: string;
  button?: string;
  onCode: (code: string) => void;
}

export function CodeEntry({ label, button = 'Find', onCode }: CodeEntryProps) {
  const picker = useContext(PickerEntry);
  const [own, setOwn] = useState('');
  const text = picker ? picker.text : own;
  useReloadLoss(!!own && (button === 'Receive' ? 'the serial number or bin code you typed' : 'the code you typed'));
  return (
    <form
      class="entry"
      onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim()) return;
        if (picker) return picker.onEnter(text.trim());
        onCode(text.trim());
        setOwn('');
      }}
    >
      <input
        ref={picker?.field}
        type="text"
        aria-label={label}
        placeholder={label}
        value={text}
        autocomplete="off"
        spellcheck={false}
        enterkeyhint="search"
        onFocus={(event) => reveal(event.currentTarget)}
        onInput={(event) => (picker?.onText ?? setOwn)(event.currentTarget.value)}
      />
      {text && picker?.onClear && (
        <button type="button" class="entry-clear" onClick={picker.onClear} aria-label="Clear search">
          <Icon name="close" />
        </button>
      )}
      <button type="submit">{button}</button>
    </form>
  );
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = `${plainText(title)} · binventory`;
  }, [title]);
}
