import { useEffect, useState } from 'preact/hooks';
import type { StockChanges } from '../shared/inputs.js';
import type { Thing } from '../shared/types.js';
import { api } from './api.js';
import { messageOf } from './hooks.js';
import { reloadChanged } from './reload.js';
import { sayUsedUp } from './used-up.js';

/** Taps with less than this between them are one change, with one line in the history. */
export const TOGETHER = 1500;

/** What was tapped for one consumable in a list. */
export interface Tally {
  /** How many were left before everything that is not saved yet. */
  from: number;
  /** Not sent yet. Below zero when more was taken than stowed. */
  tapped: number;
  timer?: ReturnType<typeof setTimeout> | undefined;
  /** Sent, and not known to be saved. It keeps its key, so that the server never counts it twice. */
  sent?: StockChanges[number] | undefined;
  earlier?: StockChanges | undefined;
  isSending?: boolean;
  /** Why the last answer was not a good one. */
  problem?: string | undefined;
  /** The last good answer. It is right until a list is as new. */
  saved?: Pick<Thing, 'quantity' | 'lastSeenAt'>;
}

/** They outlive the list, so that a problem is still there when the person comes back to it. */
const tallies = new Map<string, Tally>();
const watchers = new Set<() => void>();
const tell = () => {
  reloadChanged();
  for (const redraw of watchers) redraw();
};

export const isUnsaved = ({ tapped, sent }: Tally) => tapped !== 0 || sent !== undefined;
export const hasUnsavedTaps = () => [...tallies.values()].some(isUnsaved);

function leftOf(thing: Thing): number {
  const tally = tallies.get(thing.id);
  if (tally && isUnsaved(tally) && !tally.problem) {
    const from = tally.earlier?.reduce((left, { by }) => Math.max(0, left + by), tally.from) ?? tally.from;
    return Math.max(0, Math.max(0, from + (tally.sent?.by ?? 0)) + tally.tapped);
  }
  const isNewer = tally?.saved && tally.saved.lastSeenAt > thing.lastSeenAt;
  return (isNewer ? tally.saved!.quantity : thing.quantity)!;
}

async function send(id: string, tally: Tally) {
  if (tally.isSending) return;
  if (!tally.sent) {
    tally.sent = { by: tally.tapped, key: crypto.randomUUID() };
    tally.tapped = 0;
  }
  tally.isSending = true;
  tell();
  const sent = tally.sent;
  const { by, key } = sent;
  try {
    const thing = tally.earlier
      ? await api.saveTaps(id, [...tally.earlier, sent])
      : by < 0 ? await api.pick(id, { take: -by }, key) : await api.restock(id, { add: by }, key);
    if (sent !== tally.sent) return;
    tally.from = thing.quantity ?? 0;
    tally.saved = { quantity: thing.quantity, lastSeenAt: thing.lastSeenAt };
    tally.sent = undefined;
    tally.earlier = undefined;
    tally.problem = undefined;
    if (!tally.tapped) sayUsedUp(thing);
  } catch (failure) {
    if (sent !== tally.sent) return;
    tally.problem = messageOf(failure);
  }
  tally.isSending = false;
  tell();
  if (tally.timer === undefined) saveTaps(id);
}

function leavePage() {
  for (const [id, tally] of tallies) {
    if (!tally.tapped || tally.problem) continue;
    if (tally.sent) {
      tally.earlier = [...(tally.earlier ?? []), tally.sent];
      tally.sent = undefined;
      tally.isSending = false;
    }
    saveTaps(id);
  }
}

/** Takes one away, or puts one back. */
export function tap(thing: Thing, by: 1 | -1) {
  if (!tallies.size) addEventListener('pagehide', leavePage);
  const tally = tallies.get(thing.id) ?? { from: 0, tapped: 0 };
  if (!isUnsaved(tally)) tally.from = leftOf(thing);
  tally.tapped += by;
  clearTimeout(tally.timer);
  tally.timer = setTimeout(() => saveTaps(thing.id), TOGETHER);
  tallies.set(thing.id, tally);
  tell();
}

/** Saves what was tapped without waiting for more. After a problem, only the person decides whether to go on. */
export function saveTaps(id: string) {
  const tally = tallies.get(id);
  if (!tally) return;
  clearTimeout(tally.timer);
  tally.timer = undefined;
  if (isUnsaved(tally) && !tally.problem) void send(id, tally);
}

/** Sends the same change again. If it was saved the first time, only its answer was lost. */
export function tryAgain(id: string) {
  const tally = tallies.get(id);
  if (tally?.sent) void send(id, tally);
}

/** The consumable with what was tapped, before the server has answered. */
export function useTally<T extends Thing | undefined>(thing: T) {
  const [, redraw] = useState({});
  useEffect(() => {
    const watch = () => redraw({});
    watchers.add(watch);
    return () => void watchers.delete(watch);
  }, []);
  const tally = thing && tallies.get(thing.id);
  if (!thing || !tally || thing.quantity === null) return { thing, tally };
  return { thing: { ...thing, quantity: leftOf(thing) }, tally };
}
