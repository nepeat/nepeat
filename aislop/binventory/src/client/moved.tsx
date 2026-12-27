import { useEffect, useMemo, useState } from 'preact/hooks';
import { confirmedMove } from '../shared/move.js';
import { movePlaces } from '../shared/tree.js';
import { fullName, nameOfPlace } from '../shared/names.js';
import type { Thing } from '../shared/types.js';
import { api } from './api.js';
import { messageOf } from './hooks.js';
import { Icon } from './icons.js';
import { RETURNED } from './returns.js';
import { Notice } from './ui.js';

/** Long enough to notice a move that was a mistake. */
const SHOWN_FOR = 20_000;
const CHANGED = 'binventory:moved';

/** Counts only as long as a list still has the place as it was before. The first newer list knows better. */
interface Move {
  code: string;
  from: string | null;
  lastSeenAt: number;
  to: string | null;
}

interface Message {
  text: string;
  tone: 'good' | 'bad';
  /** Until someone closes it. */
  stays?: boolean;
  undo?: () => void;
  link?: { address: string; label: string };
}

interface Moves {
  byCode: ReadonlyMap<string, Move>;
  latest: Move | undefined;
  message: Message | undefined;
}

let moves: Moves = { byCode: new Map(), latest: undefined, message: undefined };
let queue: Promise<void> = Promise.resolve();

function update(next: Partial<Moves>) {
  moves = { ...moves, ...next };
  dispatchEvent(new Event(CHANGED));
}

export const tell = (message: Message | undefined) => update({ message });

/** Shows the move at once and saves it after the ones before it. */
function relocate(thing: Thing, to: string | null, save: () => Promise<Message>, failed: string) {
  const move: Move = { code: thing.code, from: thing.parent, lastSeenAt: thing.lastSeenAt, to };
  update({ byCode: new Map(moves.byCode).set(thing.code, move), latest: move, message: undefined });
  queue = queue.then(async () => {
    try {
      tell(await save());
    } catch (failure) {
      const byCode = new Map(moves.byCode);
      if (byCode.get(thing.code) === move) byCode.delete(thing.code);
      update({ byCode, message: { text: `${failed} ${messageOf(failure)}`, tone: 'bad', stays: true } });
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
    const moved = await api.move(thing.code, confirmedMove(thing, to));
    return {
      tone: 'good',
      text: `${thing.name} moved ${way}.`,
      undo: () => putBack(moved, thing),
    };
  };
  relocate(thing, to?.code ?? null, save, `${thing.name} was not moved.`);
}

function putBack(moved: Thing, { path, parent }: Thing) {
  const from = nameOfPlace(path);
  const save = async (): Promise<Message> => {
    await api.undoMove(moved.code, { movedAt: moved.lastSeenAt });
    return { tone: 'good', text: `${moved.name} ${from ? `is back in ${from}` : 'stands on its own again'}.` };
  };
  relocate(moved, parent, save, `${moved.name} was not put back.`);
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
  const { byCode, latest } = useMoves();
  const moved = useMemo(() => {
    const isNews = ({ code, parent, lastSeenAt }: Thing) => {
      const move = byCode.get(code);
      return move !== undefined && move.from === parent && move.lastSeenAt === lastSeenAt;
    };
    return movePlaces(places, new Map(places.filter(isNews).map(({ code }) => [code, byCode.get(code)!.to])));
  }, [places, byCode]);
  return { places: moved, latest };
}

/** Says what was moved in the tree, on whatever page is open by then, and takes it back. */
export function MovedNotice() {
  const { message } = useMoves();
  const [isInUse, setInUse] = useState(false);
  useEffect(() => {
    if (!message) setInUse(false);
    if (!message || message.stays || isInUse) return;
    const timer = setTimeout(() => tell(undefined), SHOWN_FOR);
    return () => clearTimeout(timer);
  }, [message, isInUse]);
  if (!message) return null;
  const { text, tone, undo, link } = message;
  return (
    <div
      class="moved"
      onPointerEnter={() => setInUse(true)}
      onPointerLeave={() => setInUse(false)}
      onFocusIn={() => setInUse(true)}
      onFocusOut={() => setInUse(false)}
    >
      <Notice tone={tone}>
        <p>{text}</p>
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
        <button type="button" class="dismiss" onClick={() => tell(undefined)}>
          <Icon name="close" label="Close" />
        </button>
      </Notice>
    </div>
  );
}
