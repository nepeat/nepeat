import { nameOfPlace, tagged } from '../shared/names.js';
import { isUsedUp, type Thing } from '../shared/types.js';
import { api, Refused } from './api.js';
import { messageOf } from './hooks.js';
import { tell } from './moved.js';
import { RETURNED } from './returns.js';

async function takeBack(thing: Thing, failed: string, save: (key: string) => Promise<{ about: Thing; text: string }>, key: string = crypto.randomUUID()) {
  tell(undefined);
  try {
    tell({ tone: 'good', ...(await save(key)) });
  } catch (failure) {
    // Without an answer it may be done already. The same key does not do it twice.
    const again = failure instanceof Refused ? {} : { undo: () => void takeBack(thing, failed, save, key) };
    tell({ tone: 'bad', text: `${tagged(thing)} ${failed} ${messageOf(failure)}`, stays: true, ...again });
    dispatchEvent(new Event(RETURNED));
  }
}

const usedUp = (place: string | undefined) => (place ? ` is used up and no longer in ${place}.` : ' is used up.');

/** Says that a change took the last of something, which is gone from the list by then, and takes that change back. */
export function sayUsedUp(thing: Thing & { usedAt?: number }) {
  if (!isUsedUp(thing) || thing.usedAt !== thing.lastSeenAt) return;
  const place = nameOfPlace(thing.path);
  tell({
    tone: 'good',
    about: thing,
    text: usedUp(place),
    undo: () => void takeBack(thing, 'was not put back.', async (key) => {
      const back = await api.undoUse(thing.id, { usedAt: thing.lastSeenAt }, key);
      return { about: back, text: place ? ` is back in ${place}.` : ' is back.' };
    }),
  });
}

/** Says where lots went that were stowed at once, and takes all of them back. */
export function sayStowed(thing: Thing & { stowedAt?: number }, onUndone?: () => void) {
  if (thing.stowedAt !== thing.lastSeenAt) return;
  const place = nameOfPlace(thing.path);
  tell({
    tone: 'good',
    about: thing,
    text: place ? ` is in ${place}.` : ' is back.',
    undo: () => void takeBack(thing, 'was not taken out.', async (key) => {
      const about = await api.undoRestock(thing.id, { stowedAt: thing.lastSeenAt }, key);
      onUndone?.();
      return { about, text: usedUp(place) };
    }),
  });
}
