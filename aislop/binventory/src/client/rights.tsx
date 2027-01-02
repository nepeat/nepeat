import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { WRITERS_ONLY, type Role } from '../shared/households.js';
import type { Problem as Refusal } from '../shared/move.js';
import { tagged } from '../shared/names.js';
import { isGone, type Thing } from '../shared/types.js';
import { accountId } from './account-storage.js';

const CHANGED = new EventTarget();
let isMember = typeof document !== 'undefined' && document.documentElement.dataset['role'] === 'member';

/** An owner can change it while the page is open. The server refuses what somebody may not do in any case. */
export function followRole(role: Role) {
  if (isMember === (role === 'member')) return;
  isMember = role === 'member';
  CHANGED.dispatchEvent(new Event('change'));
}

/** Whether this person may change more here than places and numbers. */
export const mayWrite = () => !isMember;

/** Members change and take back only what they did themselves. */
export const isOwn = (person: number | null) => mayWrite() || String(person) === accountId;

export function useMayWrite() {
  const [may, setMay] = useState(mayWrite);
  useEffect(() => {
    const look = () => setMay(mayWrite());
    look();
    CHANGED.addEventListener('change', look);
    return () => CHANGED.removeEventListener('change', look);
  }, []);
  return may;
}

export const ForWriters = ({ children }: { children: ComponentChildren }) => useMayWrite() ? <>{children}</> : null;

/** What a member leaves where it is. */
export const mayMove = (thing: Pick<Thing, 'portable' | 'state'>) => mayWrite() || (thing.portable && !isGone(thing.state));
export const moveRefusal = (thing: Thing): Refusal | null =>
  mayMove(thing) ? null : { text: `Only writers can move ${tagged(thing)}.` };

const WRITING = /^\/(?:new|scripts|suggestions|attributes|printer|hints?|scan\/hints|types\/new|types\/\d+\/edit|orders\/(?:new|invoices)|orders\/\d+\/(?:edit|receive)|[^/]+\/edit)(?:\/|$)/;
export const isForWriters = (path: string) => WRITING.test(path);

export const WritersOnly = () => (
  <main>
    <p class="empty">{WRITERS_ONLY}</p>
    <div class="buttons"><a class="button" href="/">Go to search</a></div>
  </main>
);
