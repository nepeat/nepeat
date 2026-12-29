import { loanProblem } from './loans.js';
import { fullName, nameOfPlace, tagged } from './names.js';
import type { Reference, Thing } from './types.js';
import { isBin, isGone, isPlaceType, isShelf, isTier, isUsedUp } from './types.js';

/**
 * `allow` is the code of an asset that nothing goes into until someone turns that on, and `tiers` the code of a
 * shelf that has a tier for it.
 */
export type Problem = { text: string; open?: string; allow?: string; tiers?: string; alreadyThere?: true; moveBin?: Reference };

const isAtRest = (thing: Thing) =>
  (thing.state === 'stored' || thing.state === 'for_sale') && thing.sighting === 'seen';

/** Only a stationary location needs confirmation. */
export const moveQuestion = (source: Thing, destination: Thing | null): string | null =>
  source.type === 'location' && !source.portable
    ? `${tagged(source)} is stationary. Move it ${destination ? `to ${fullName(destination)}` : `out of ${nameOfPlace(source.path) ?? 'where it is'}`}?`
    : null;

export const confirmedMove = (source: Thing, destination: Thing | null) => ({
  from: source.parent,
  ...(isBin(source) && { fromDrawer: source.drawer ?? null }),
  ...(source.compartment && { fromCompartment: source.compartment }),
  fromState: source.state,
  to: destination?.id ?? null,
  moveStationary: !source.portable,
});

export function partProblem(source: Thing): Problem | null {
  if (source.loan) return loanProblem(source);
  if (isUsedUp(source)) return { text: `${tagged(source)} is used up. Stow it with how many there are now.`, open: source.code };
  if (source.slot) {
    const bin = source.path.at(-1)!;
    return { text: `${tagged(source)} is a slot in ${tagged(bin)}. Move the bin instead.`, open: bin.code };
  }
  if (!isTier(source)) return null;
  const shelf = source.path.at(-1);
  if (!shelf) return { text: `${tagged(source)} is a part of its shelf. Move the shelf instead.` };
  return { text: `${tagged(source)} is a part of ${tagged(shelf)}. Move the shelf instead.`, open: shelf.code };
}

export const movedSince = (source: Thing) => `${tagged(source)} has moved since then. Check where it is and try again.`;

export const canMoveTogether = (item: Thing) => !item.loan && !isUsedUp(item) && (!isPlaceType(item.type) || isBin(item)) && !isGone(item.state) && item.portable;

export function nestedSelection(items: Thing[]) {
  const selected = new Set(items.map(({ id }) => id));
  for (const item of items) {
    const parent = item.path.find(({ id }) => selected.has(id));
    if (parent) return `${tagged(item)} is inside ${tagged(parent)}. Choose just one of them.`;
  }
  return null;
}

/** Where nothing asks that question, as while stowing or counting. */
export function sourceProblem(source: Thing): Problem | null {
  const problem = partProblem(source);
  if (problem) return problem;
  if (source.portable) return null;
  return { text: `${tagged(source)} is stationary. Open its page to move it on purpose.`, open: source.code };
}

export function holderProblem(holder: Thing): Problem | null {
  if (holder.loan) return loanProblem(holder);
  if (isShelf(holder)) return { text: `Choose a level of ${tagged(holder)}.`, tiers: holder.code };
  if (isPlaceType(holder.type)) return null;
  if (holder.type === 'consumable') return { text: `${tagged(holder)} is a consumable and cannot hold anything.` };
  if (isGone(holder.state)) return { text: `${tagged(holder)} is gone, so nothing can go in it.` };
  return holder.holdsThings ? null : { text: `Nothing goes into ${tagged(holder)} unless you allow it.`, allow: holder.code };
}

/** Something that is not saved yet has no code. */
export function placementProblem(source: Pick<Thing, 'type' | 'name'> & { code?: string }, destination: Thing): Problem | null {
  if (source.type === 'location' && destination.type !== 'location') {
    const kind = destination.type === 'asset' ? 'an asset' : isShelf(destination) || isTier(destination) ? 'a shelf' : `a ${destination.type}`;
    const name = source.code === undefined ? source.name : tagged({ name: source.name, code: source.code });
    return { text: `${name} is a location and cannot go into ${kind}.` };
  }
  return holderProblem(destination);
}

export function destinationProblem(source: Thing, destination: Thing | null): Problem | null {
  const stays = partProblem(source);
  if (stays) return stays;
  if (destination === null) {
    if (!isPlaceType(source.type)) return { text: 'Only locations and bins can stand on their own.' };
    return source.parent === null ? { text: `${tagged(source)} already stands on its own.` } : null;
  }
  if (destination.id === source.id) return { text: `${tagged(source)} cannot be moved into itself.` };
  if (destination.path.some((place) => place.id === source.id)) {
    return { text: `${fullName(destination)} is inside ${tagged(source)}, so ${tagged(source)} cannot go in it.` };
  }
  const problem = placementProblem(source, destination);
  if (problem) return problem;
  if (source.parent === destination.id && isAtRest(source)) {
    return { text: `${tagged(source)} is already in ${fullName(destination)}.`, alreadyThere: true };
  }
  return null;
}

export type MoveFlow =
  | { step: 'source'; problem: Problem | null }
  | { step: 'destination'; source: Thing; problem: Problem | null }
  /** Goes on once the `moveQuestion` is answered, if there is one. */
  | { step: 'ready'; source: Thing; destination: Thing | null };

export const startMove: MoveFlow = { step: 'source', problem: null };

export const unknownCode = (code: string): Problem => ({ text: `Nothing has the code ${code}. Scan again.` });

export function reportProblem(flow: MoveFlow, problem: Problem): MoveFlow {
  if (flow.step === 'ready') return { step: 'destination', source: flow.source, problem };
  return { ...flow, problem };
}

export function chooseThing(flow: MoveFlow, thing: Thing | null): MoveFlow {
  if (flow.step === 'ready') return flow;
  if (flow.step === 'source') {
    if (thing === null) return flow;
    if (thing.loan) return { ...flow, problem: loanProblem(thing) };
    if (thing.slot) {
      return { step: 'source', problem: { text: `${tagged(thing)} is a slot. Move the whole bin?`, moveBin: thing.path.at(-1)! } };
    }
    const problem = partProblem(thing);
    return problem ? { ...flow, problem } : { step: 'destination', source: thing, problem: null };
  }
  const problem = destinationProblem(flow.source, thing);
  return problem ? { ...flow, problem } : { step: 'ready', source: flow.source, destination: thing };
}
