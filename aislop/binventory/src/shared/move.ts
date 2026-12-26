import type { Thing } from './types.js';
import { isGone, isPlaceType } from './types.js';

/** `allow` is the code of an asset that nothing goes into until someone turns that on. */
export type Problem = { text: string; open?: string; allow?: string };

const isAtRest = (thing: Thing) =>
  (thing.state === 'stored' || thing.state === 'for_sale') && thing.sighting === 'seen';

/** Only a stationary location needs confirmation. */
export const moveQuestion = (source: Thing, destination: Thing | null): string | null =>
  source.type === 'location' && !source.portable
    ? `${source.name} is stationary. Move it to ${destination?.name ?? 'the top level'}?`
    : null;

export const confirmedMove = (source: Thing, destination: Thing | null) => ({
  from: source.parent,
  to: destination?.code ?? null,
  moveStationary: !source.portable,
});

/** Where nothing asks that question, as while stowing or counting. */
export function sourceProblem(source: Thing): Problem | null {
  if (source.portable) return null;
  return { text: `${source.name} is stationary. Open its page to move it on purpose.`, open: source.code };
}

export function holderProblem(holder: Thing): Problem | null {
  if (isPlaceType(holder.type)) return null;
  if (holder.type === 'consumable') return { text: `${holder.name} is a consumable and cannot hold anything.` };
  if (isGone(holder.state)) return { text: `${holder.name} is gone, so nothing can go in it.` };
  return holder.holdsThings ? null : { text: `Nothing goes into ${holder.name} unless you allow it.`, allow: holder.code };
}

export function placementProblem(source: Pick<Thing, 'type' | 'name'>, destination: Thing): Problem | null {
  if (source.type === 'location' && destination.type !== 'location') {
    const kind = destination.type === 'asset' ? 'an asset' : `a ${destination.type}`;
    return { text: `${source.name} is a location and cannot go into ${kind}.` };
  }
  return holderProblem(destination);
}

export function destinationProblem(source: Thing, destination: Thing | null): Problem | null {
  if (destination === null) {
    if (!isPlaceType(source.type)) return { text: 'Only locations and bins can sit at the top level.' };
    return source.parent === null ? { text: `${source.name} is already at the top level.` } : null;
  }
  if (destination.code === source.code) return { text: `${source.name} cannot be moved into itself.` };
  if (destination.path.some((place) => place.code === source.code)) {
    return { text: `${destination.name} is inside ${source.name}, so ${source.name} cannot go in it.` };
  }
  const problem = placementProblem(source, destination);
  if (problem) return problem;
  if (source.parent === destination.code && isAtRest(source)) {
    return { text: `${source.name} is already in ${destination.name}.` };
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
    return thing === null ? flow : { step: 'destination', source: thing, problem: null };
  }
  const problem = destinationProblem(flow.source, thing);
  return problem ? { ...flow, problem } : { step: 'ready', source: flow.source, destination: thing };
}
