import { createContext } from 'preact';
import { useLayoutEffect } from 'preact/hooks';

/** Told before this page is loaded again or left for good. */
export const RELOADING = 'binventory:reloading';
export const keepDrafts = () => dispatchEvent(new Event(RELOADING));

export const RequestReload = createContext<(update: boolean) => void>(() => {});
export const reloadChanges = new EventTarget();
export const reloadChanged = () => reloadChanges.dispatchEvent(new Event('change'));

const pending = new Set<{ what: string; sending: boolean }>();

function track(what: string, sending: boolean) {
  const item = { what, sending };
  pending.add(item);
  reloadChanged();
  return () => {
    pending.delete(item);
    reloadChanged();
  };
}

export function useReloadLoss(what: string | false | undefined) {
  useLayoutEffect(() => what ? track(what, false) : undefined, [what]);
}

export const sending = (what: string) => track(what, true);

export function reloadRisks() {
  const lost = new Set<string>();
  const sent = new Set<string>();
  for (const item of pending) (item.sending ? sent : lost).add(item.what);
  return { lost, sent };
}

export const photoLoss = (count: number, form: string) =>
  count > 0 && `the ${count === 1 ? 'photo' : `${count} photos`} in ${form}`;
