import { useEffect, useMemo, useState } from 'preact/hooks';
import { confirmedMove } from '../shared/move.js';
import { movePlaces } from '../shared/tree.js';
import { fullName, nameOfPlace, tagged } from '../shared/names.js';
import type { Thing } from '../shared/types.js';
import { api } from './api.js';
import { messageOf } from './hooks.js';
import { Icon } from './icons.js';
import { useNewLabels } from './printing/new-label.js';
import { RETURNED } from './returns.js';
import { NameLink, Names, Notice } from './ui.js';

/** Long enough to notice a move that was a mistake. */
const SHOWN_FOR = 20_000;
const CHANGED = 'binventory:moved';

/** Counts only as long as a list still has the place as it was before. The first newer list knows better. */
interface Move {
  id: string;
  from: string | null;
  lastSeenAt: number;
  to: string | null;
}

interface Message {
  /** What moved. The text goes on after its name. */
  about?: Thing;
  added?: { things: Thing[]; path: string };
  text: string;
  tone: 'good' | 'bad';
  /** Until someone closes it. */
  stays?: boolean;
  undo?: () => void;
  link?: { address: string; label: string };
}

interface Moves {
  byId: ReadonlyMap<string, Move>;
  latest: Move | undefined;
  message: Message | undefined;
}

let moves: Moves = { byId: new Map(), latest: undefined, message: undefined };
let queue: Promise<void> = Promise.resolve();

function update(next: Partial<Moves>) {
  moves = { ...moves, ...next };
  dispatchEvent(new Event(CHANGED));
}

export const tell = (message: Message | undefined) => update({ message });

export function sayAdded(things: Thing[]) {
  if (moves.message?.tone === 'bad' && moves.message.stays) return;
  tell({ tone: 'good', added: { things, path: location.pathname }, text: things.length === 1 ? ' is in here now.' : ' are in here now.' });
}

/** Shows the move at once and saves it after the ones before it. */
function relocate(thing: Thing, to: string | null, save: () => Promise<Message>, failed: string) {
  const move: Move = { id: thing.id, from: thing.parent, lastSeenAt: thing.lastSeenAt, to };
  update({ byId: new Map(moves.byId).set(thing.id, move), latest: move, message: undefined });
  queue = queue.then(async () => {
    try {
      tell(await save());
    } catch (failure) {
      const byId = new Map(moves.byId);
      if (byId.get(thing.id) === move) byId.delete(thing.id);
      update({ byId, message: { text: `${failed} ${messageOf(failure)}`, tone: 'bad', stays: true } });
      // It was refused because something is different from what this page shows.
      dispatchEvent(new Event(RETURNED));
    }
  });
}

/** Whoever calls this for a stationary location has asked the question. */
export function movePlace(thing: Thing, to: Thing | null) {
  const from = nameOfPlace(thing.path);
  const way = to ? `${from ? `from ${from} ` : ''}to ${fullName(to)}` : `out of ${from}`;
  const save = async (): Promise<Message> => {
    const moved = await api.move(thing.id, confirmedMove(thing, to));
    return {
      tone: 'good',
      about: moved,
      text: ` moved ${way}.`,
      undo: () => putBack(moved, thing),
    };
  };
  relocate(thing, to?.id ?? null, save, `${tagged(thing)} was not moved.`);
}

function putBack(moved: Thing, { path, parent }: Thing) {
  const from = nameOfPlace(path);
  const save = async (): Promise<Message> => {
    await api.undoMove(moved.id, { movedAt: moved.lastSeenAt });
    return { tone: 'good', about: moved, text: from ? ` is back in ${from}.` : ' stands on its own again.' };
  };
  relocate(moved, parent, save, `${tagged(moved)} was not put back.`);
}

function useMoves(): Moves {
  const [current, setCurrent] = useState(moves);
  useEffect(() => {
    const follow = () => setCurrent(moves);
    follow();
    addEventListener(CHANGED, follow);
    return () => removeEventListener(CHANGED, follow);
  }, []);
  return current;
}

/** The places with every move that the list does not know about yet, and the last move that was made on this page. */
export function useMovedPlaces(places: Thing[]) {
  const { byId, latest } = useMoves();
  const moved = useMemo(() => {
    const isNews = ({ id, parent, lastSeenAt }: Thing) => {
      const move = byId.get(id);
      return move !== undefined && move.from === parent && move.lastSeenAt === lastSeenAt;
    };
    return movePlaces(places, new Map(places.filter(isNews).map(({ id }) => [id, byId.get(id)!.to])));
  }, [places, byId]);
  return { places: moved, latest };
}

/** Says what was moved in the tree, on whatever page is open by then, and takes it back. */
export function MovedNotice() {
  const { message } = useMoves();
  const added = message?.added;
  const labels = useNewLabels();
  const dismiss = added && (added.path !== location.pathname || labels.some((label) =>
    label.problem && added.things.some((thing) => label.things.some(({ id }) => thing.id === id))));
  const [isInUse, setInUse] = useState(false);
  useEffect(() => {
    if (dismiss) return tell(undefined);
    if (!message) setInUse(false);
    if (!message || message.stays || isInUse) return;
    const timer = setTimeout(() => tell(undefined), added ? 5000 : SHOWN_FOR);
    return () => clearTimeout(timer);
  }, [message, isInUse, dismiss]);
  if (!message || dismiss) return null;
  const { about, text, tone, undo, link } = message;
  return (
    <div
      class="moved [&>.notice]:m-0 [&>.notice]:flex [&>.notice]:flex-wrap [&>.notice]:items-center [&>.notice]:gap-2 [&>.notice]:shadow-[0_0.5rem_1.5rem_rgb(0_0_0/0.35)]"
      onPointerEnter={() => setInUse(true)}
      onPointerLeave={() => setInUse(false)}
      onFocusIn={(event) => {
        // A tap leaves the focus on the link, and nobody is there any more once the next page is open.
        if ((event.target as Element).matches(':focus-visible')) setInUse(true);
      }}
      onFocusOut={() => setInUse(false)}
    >
      <Notice tone={tone}>
        <p class="m-0 flex-[1_1_8rem] wrap-anywhere">
          {about && <NameLink of={about} />}
          {added?.things.map((thing, index) => (
            <span key={thing.id}>{index > 0 && ', '}<NameLink of={thing} /></span>
          ))}
          <Names text={text} />
        </p>
        {undo && (
          <button type="button" class="primary" onClick={undo}>
            Undo
          </button>
        )}
        {link && (
          <a class="button" href={link.address} onClick={() => tell(undefined)}>
            {link.label}
          </a>
        )}
        <button type="button" class="dismiss min-w-touch bg-transparent p-0 text-quiet" onClick={() => tell(undefined)}>
          <Icon name="close" label="Close" />
        </button>
      </Notice>
    </div>
  );
}
