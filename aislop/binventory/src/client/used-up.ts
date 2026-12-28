import { nameOfPlace, tagged } from '../shared/names.js';
import { isUsedUp, type Thing } from '../shared/types.js';
import { api, Refused } from './api.js';
import { messageOf } from './hooks.js';
import { tell } from './moved.js';
import { RETURNED } from './returns.js';

async function putBack(thing: Thing, key: string) {
  const place = nameOfPlace(thing.path);
  tell(undefined);
  try {
    const back = await api.undoUse(thing.id, { usedAt: thing.lastSeenAt }, key);
    tell({ tone: 'good', about: back, text: place ? ` is back in ${place}.` : ' is back.' });
  } catch (failure) {
    // Without an answer it may be back already. The same key does not put it back twice.
    const again = failure instanceof Refused ? {} : { undo: () => void putBack(thing, key) };
    tell({ tone: 'bad', text: `${tagged(thing)} was not put back. ${messageOf(failure)}`, stays: true, ...again });
    dispatchEvent(new Event(RETURNED));
  }
}

/** Says that a change took the last of something, which is gone from the list by then, and takes that change back. */
export function sayUsedUp(thing: Thing & { usedAt?: number }) {
  if (!isUsedUp(thing) || thing.usedAt !== thing.lastSeenAt) return;
  const place = nameOfPlace(thing.path);
  tell({
    tone: 'good',
    about: thing,
    text: place ? ` is used up and no longer in ${place}.` : ' is used up.',
    undo: () => void putBack(thing, crypto.randomUUID()),
  });
}
