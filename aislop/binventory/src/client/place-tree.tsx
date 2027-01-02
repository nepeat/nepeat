import { render, type AnchorHTMLAttributes, type ComponentChildren } from 'preact';
import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { placeAddress } from '../shared/addresses.js';
import { destinationProblem, moveQuestion, partProblem } from '../shared/move.js';
import { fullName, tagged } from '../shared/names.js';
import { compareThings } from '../shared/tree.js';
import { isTier, type Thing } from '../shared/types.js';
import { DateHint, type DatesInside } from './date-hint.js';
import { watchDrags, type Point, type Spot } from './drag.js';
import { Icon, ThingIcon } from './icons.js';
import { MoveQuestion } from './move-question.js';
import { movePlace, tell, useMovedPlaces } from './moved.js';
import { isPlace, Name, Names } from './ui.js';
import { moveRefusal } from './rights.js';

const DEEPEST_OPEN = 2;
const ABOVE_FINGER = 24;
const BELOW_MOUSE = 14;

interface Drag {
  source: Thing;
  spot: Spot;
  /** Folded places that the pointer rested on. They close again if nothing is dropped in them. */
  opened: ReadonlySet<string>;
  carried: ReturnType<typeof carry>;
}

const find = (places: Thing[], id: string) => places.find((place) => place.id === id);

/** An asset that holds something is in the tree too, but an item can have a state that Undo would not bring back. */
function refuse(asset: Thing) {
  tell({
    text: `${tagged(asset)} is an asset. Only locations and bins can be dragged.`,
    tone: 'bad',
    link: { address: `/move?from=${asset.code}`, label: 'Move it' },
  });
}

/** What follows the pointer. It stands outside of the page, so that no pane covers it or cuts it off. */
function carry(thing: Thing, isTouch: boolean) {
  const holder = document.createElement('div');
  holder.className = 'carried';
  holder.ariaHidden = 'true';
  document.body.append(holder);
  return {
    say: (hint: string, isRefused: boolean) =>
      render(
        <div class={`animate-[lifted_0.16s_ease-out] rounded-md border-2 bg-surface px-3 py-2 shadow-[0_0.5rem_1.5rem_rgb(0_0_0/0.35)] motion-reduce:animate-none ${isRefused ? 'border-quiet' : 'border-ink'}`}>
          <b class="line-clamp-2 wrap-anywhere [&_.icon]:mr-2 [&_.icon]:size-[1.1rem] [&_.icon]:align-[-0.2rem]">
            <ThingIcon thing={thing} decorative />
            <Name of={thing} />
          </b>
          <small class="line-clamp-2 wrap-anywhere">
            <Names text={hint} />
          </small>
        </div>,
        holder,
      ),
    moveTo: ({ x, y }: Point) => {
      const { offsetWidth: width, offsetHeight: height } = holder;
      const left = isTouch ? x - width / 2 : x + BELOW_MOUSE;
      const top = isTouch ? y - height - ABOVE_FINGER : y + BELOW_MOUSE;
      holder.style.setProperty('--carry-x', `${left}px`);
      holder.style.setProperty('--carry-y', `${top}px`);
    },
    remove: () => {
      render(null, holder);
      holder.remove();
    },
  };
}

interface BranchProps {
  place: Thing;
  depth: number;
  inside: ReadonlyMap<string | null, Thing[]>;
  dates: ReadonlyMap<string, DatesInside>;
  isOpen: (id: string, depth: number) => boolean;
  onTurn: (id: string, open: boolean) => void;
  markOf: (place: Thing) => 'here' | 'refused' | undefined;
  lifted: string | undefined;
  landed: string | undefined;
  tabStop: string | undefined;
  link: PlaceTreeProps['link'];
  line: PlaceTreeProps['children'];
}

function Branch({ place, depth, ...tree }: BranchProps) {
  const { id, code, name } = place;
  const children = tree.inside.get(id) ?? [];
  const open = tree.isOpen(id, depth);
  const isKeyed = tree.tabStop !== undefined;
  return (
    <li>
      <div
        class="branch"
        data-place={id}
        data-drop={tree.markOf(place)}
        data-lifted={id === tree.lifted || undefined}
        data-landed={id === tree.landed || undefined}
      >
        {children.length > 0 ? (
          <button
            type="button"
            class="fold"
            tabIndex={isKeyed ? -1 : undefined}
            aria-expanded={open}
            aria-label={`Show what is in ${name}`}
            onClick={() => tree.onTurn(id, !open)}
          >
            <Icon name="chevron" />
          </button>
        ) : (
          <span class="fold" />
        )}
        <a href={placeAddress(code)} tabIndex={isKeyed ? (id === tree.tabStop ? 0 : -1) : undefined} {...tree.link?.(place)}>
          {tree.line(place)}
        </a>
        <DateHint place={place} below={open || !children.length ? undefined : tree.dates.get(id)} compact={isKeyed} />
      </div>
      {open && children.length > 0 && (
        <ul class="ml-[clamp(-2px,100%-17rem,1.35rem)] border-l-2 border-line">
          {children.map((child) => (
            <Branch key={child.id} place={child} depth={depth + 1} {...tree} />
          ))}
        </ul>
      )}
    </li>
  );
}

interface PlaceTreeProps {
  places: Thing[];
  /** The places that were folded or unfolded, and are not as the depth says. */
  turned: Map<string, boolean>;
  /** An ID. With it, Tab stops only there, and the arrow keys reach the other places. */
  tabStop?: string | undefined;
  link?: (place: Thing) => Pick<AnchorHTMLAttributes, 'aria-current'>;
  /** What the line of a place says. */
  children: (place: Thing) => ComponentChildren;
}

export function PlaceTree({ places: listed, turned, tabStop, link, children: line }: PlaceTreeProps) {
  const [, redraw] = useState(0);
  const [asked, setAsked] = useState<{ thing: Thing; to: Thing | null }>();
  const { places: current, latest } = useMovedPlaces(listed);
  const tree = useRef<HTMLUListElement>(null);
  const drag = useRef<Drag>(undefined);
  const hint = useId();

  // Nothing may move under the pointer, so a newer list has to wait until the drag is over.
  const shown = useRef(current);
  if (!drag.current) shown.current = current;
  const newest = useRef(current);
  newest.current = current;
  const places = shown.current;
  const { inside, dates } = useMemo(() => {
    const groups = new Map<string | null, Thing[]>();
    const dates = new Map<string, DatesInside>();
    for (const place of places) {
      const parent = place.path.at(-1)?.id ?? null;
      groups.set(parent, [...(groups.get(parent) ?? []), place]);
      if (place.directDates) {
        for (const { id } of [...place.path, place]) {
          if (!dates.has(id)) dates.set(id, []);
          dates.get(id)!.push(...place.directDates);
        }
      }
    }
    for (const group of groups.values()) group.sort(compareThings);
    return { inside: groups, dates };
  }, [places]);

  const before = useRef(latest);
  const followed = useRef(latest);
  if (latest !== followed.current) {
    followed.current = latest;
    for (const { id } of (latest && find(places, latest.id)?.path) ?? []) turned.set(id, true);
  }
  const landed = latest === before.current ? undefined : latest?.id;
  useEffect(() => {
    if (landed) tree.current?.querySelector(`[data-place="${landed}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [latest]);

  useEffect(() => {
    const change = (next: Drag | undefined) => {
      drag.current = next;
      redraw((count) => count + 1);
    };
    const say = ({ source, spot, carried }: Drag) => {
      const isAway = spot === undefined || spot === source.id;
      const target = spot ? find(shown.current, spot)! : null;
      const problem = isAway ? null : destinationProblem(source, target);
      const into = target ? `${isTier(target) ? 'Onto' : 'Into'} ${fullName(target)}` : 'On its own';
      carried.say(isAway ? 'Let go to leave it where it is' : (problem?.text ?? into), isAway || problem !== null);
    };
    return watchDrags(tree.current!, {
      onLift: (id, isTouch) => {
        const source = find(shown.current, id);
        if (!source) return false;
        if (!isPlace(source)) {
          refuse(source);
          return false;
        }
        const refusal = !partProblem(source) && moveRefusal(source);
        if (refusal) {
          tell({ text: refusal.text, tone: 'bad' });
          return false;
        }
        const problem = partProblem(source);
        if (problem) {
          tell({ text: problem.text, tone: 'bad', link: { address: `/move?from=${source.path.at(-1)?.code}`, label: `Move the ${isTier(source) ? 'shelf' : 'bin'}` } });
          return false;
        }
        const next: Drag = { source, spot: id, opened: new Set(), carried: carry(source, isTouch) };
        say(next);
        change(next);
        return true;
      },
      onMove: (point, spot) => {
        const { carried, ...now } = drag.current!;
        if (spot !== now.spot) {
          const next = { ...now, carried, spot };
          say(next);
          change(next);
        }
        carried.moveTo(point);
      },
      onRest: (id) => {
        const { opened, ...now } = drag.current!;
        if (id !== now.source.id) change({ ...now, opened: new Set(opened).add(id) });
      },
      onDrop: (spot) => {
        const { source, carried } = drag.current!;
        carried.remove();
        change(undefined);
        if (spot === undefined) return;
        const to = spot === null ? null : find(shown.current, spot)!;
        if (destinationProblem(source, to)) return;
        const thing = find(newest.current, source.id) ?? source;
        if (thing.parent !== source.parent) {
          tell({ tone: 'bad', text: `${tagged(thing)} moved during the drag. Check where it is and try again.` });
          return;
        }
        if (moveQuestion(thing, to)) setAsked({ thing, to });
        else movePlace(thing, to);
      },
    });
  }, []);

  const { source, spot, opened } = drag.current ?? {};
  const isOpen = (id: string, depth: number) => opened?.has(id) || (turned.get(id) ?? depth < DEEPEST_OPEN);
  const folded = tabStop && find(places, tabStop)?.path.find(({ id }, depth) => !isOpen(id, depth));
  const markOf = (place: Thing | null) => {
    if (!source) return undefined;
    if (destinationProblem(source, place)) return 'refused';
    return spot === (place?.id ?? null) ? 'here' : undefined;
  };

  return (
    <>
      {source && (
        <div class="top-level [position:sticky] top-[calc(2.75rem+var(--inset-top))] z-2 h-0 rounded-sm" data-drop={markOf(null)}>
          <span class={`absolute inset-x-0 bottom-0 grid h-touch place-items-center rounded-sm border-2 font-condensed font-semibold ${markOf(null) === 'here' ? 'border-ink bg-label' : 'border-dashed border-quiet bg-surface'}`}>On its own</span>
        </div>
      )}
      {asked && (
        <MoveQuestion
          {...asked}
          onAnswer={(isYes) => {
            setAsked(undefined);
            if (isYes) movePlace(asked.thing, asked.to);
          }}
        />
      )}
      <p id={hint} hidden>
        Drag a place onto another one to move it, or open it and choose Move.
      </p>
      <ul class="tree" aria-describedby={hint} ref={tree}>
        {inside.get(null)?.map((place) => (
          <Branch
            key={place.id}
            place={place}
            depth={0}
            inside={inside}
            dates={dates}
            isOpen={isOpen}
            onTurn={(id, open) => {
              turned.set(id, open);
              redraw((count) => count + 1);
            }}
            markOf={markOf}
            lifted={source?.id}
            landed={landed}
            tabStop={folded ? folded.id : tabStop}
            link={link}
            line={line}
          />
        ))}
      </ul>
    </>
  );
}
