import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import { keepList, viewOf } from '../shared/addresses.js';
import { clearAsin, pieceLabel } from '../shared/amazon.js';
import { privateSearch } from '../shared/pairing.js';
import { readUbiquiti } from '../shared/units.js';
import { accountId, forAccount, householdId, multipleHomes, withoutHousehold } from './account-storage.js';

export function restoreTab() {
  if (!accountId || !householdId) return;
  const key = `single-household:${accountId}`;
  const url = new URL(location.href);
  const saved = sessionStorage.getItem(key);
  const [visit] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  if (saved && saved !== householdId && !url.searchParams.has('household') && (visit?.type === 'reload' || visit?.type === 'back_forward')) {
    url.searchParams.set('household', saved);
    return url;
  }
  if (!multipleHomes) sessionStorage.setItem(key, householdId);
}

function tabAddress(address: string) {
  if (!multipleHomes || !householdId) return address;
  const url = new URL(address, location.href);
  url.searchParams.set('household', householdId);
  return url.pathname + url.search + url.hash;
}

const pageUrl = () => multipleHomes ? withoutHousehold(location.href) : new URL(location.href);

const CHANGED = 'binventory:navigate';
export const LEAVING = 'binventory:leaving';

/** The address only has a stand-in for a number that can be a pairing code. This tab keeps the number for a reload. */
const PRIVATE_SEARCH = forAccount('private-search');
let privateQuery = readPrivateQuery();

function readPrivateQuery() {
  const kept = sessionStorage.getItem(PRIVATE_SEARCH);
  sessionStorage.removeItem(PRIVATE_SEARCH);
  return kept === null ? undefined : JSON.parse(kept) as { id: string; text: string };
}

function keepPrivateQuery() {
  if (!privateQuery || pageUrl().searchParams.get('pairing') !== privateQuery.id) return;
  sessionStorage.setItem(PRIVATE_SEARCH, JSON.stringify(privateQuery));
}
addEventListener('pagehide', keepPrivateQuery);
// iOS can drop a page in the background without another event.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') keepPrivateQuery();
  else sessionStorage.removeItem(PRIVATE_SEARCH);
});

export function searchLink(text: string, path = '/', scanned = false) {
  if (!text) return path;
  if (!privateSearch(text)) return `${path}?q=${encodeURIComponent(text)}${scanned ? '&scanned' : ''}`;
  if (privateQuery?.text !== text) privateQuery = { id: crypto.randomUUID(), text };
  return `${path}?pairing=${privateQuery.id}`;
}

export function addFromScan(text: string) {
  const label = pieceLabel(text);
  return label ? searchLink(label.identifier, '/new') : `/new?serial=${encodeURIComponent(readUbiquiti(text)?.serialNumber ?? clearAsin(text) ?? text)}`;
}

let visit = 0;
/** Grows with every step to a page, also to the one that is open already. The whole app is drawn again for each. */
export const currentVisit = () => visit;

const hasPreviousPage = () => (history.state as { previousPage?: boolean } | null)?.previousPage === true;

export const canGoBack = () => hasPreviousPage() || pageUrl().pathname + pageUrl().search !== '/';

let beforeLeaving: { check: () => Promise<boolean>; release: () => void } | undefined;

export function useBeforeLeaving(check: (() => Promise<boolean>) | undefined) {
  useLayoutEffect(() => {
    if (!check) return;
    const release = holdBack(() => {
      void check().then(async (leave) => {
        if (!leave || beforeLeaving?.release !== release) return;
        release();
        await leaving;
        goBack();
      });
      return true;
    });
    beforeLeaving = { check, release };
    return () => {
      beforeLeaving = undefined;
      release();
    };
  }, [check]);
}

export function goBack() {
  if (hasPreviousPage() || isOnTop()) history.back();
  else navigate('/', { replace: true });
}

export function navigate(address: string, { replace = false, check = !replace }: { replace?: boolean; check?: boolean } = {}) {
  const to = tabAddress(keepList(pageUrl(), address));
  const guard = beforeLeaving;
  if (guard && to !== location.pathname + location.search) {
    const proceed = async () => {
      if (check && !await guard.check()) return;
      if (beforeLeaving !== guard) return;
      if (replace) {
        guard.release();
        await leaving;
      }
      openPage(to, replace);
    };
    void proceed();
    return;
  }
  openPage(to, replace);
}

function openPage(to: string, replace: boolean) {
  if (to !== location.pathname + location.search) {
    const previousPage = !replace || isOnTop() || hasPreviousPage();
    if (!replace && !isOnTop()) dispatchEvent(new Event(LEAVING));
    const pages = (history.state as { pages?: Record<string, number> } | null)?.pages;
    const view = viewOf(new URL(to, location.href));
    const beside = pages && (view.name === 'list' || view.name === 'search') && view.opened;
    history[replace || isOnTop() ? 'replaceState' : 'pushState']({ previousPage, ...(beside && { pages }) }, '', to);
  }
  if (!replace) visit++;
  dispatchEvent(new Event(CHANGED));
  if (!replace) scrollTo(0, 0);
}

const isOnTop = () => (history.state as { isOnTop?: true } | null)?.isOnTop === true;
const putOnTop = () => history.pushState({ isOnTop: true }, '');
let leaving: Promise<unknown> = Promise.resolve();
const dialogs = new Set<() => boolean>();

/**
 * Gives something that stands on top of the page an entry of its own, so that Back does not leave the page.
 * `onBack` says whether it stays open. Call what this returns when it is gone.
 */
export function holdBack(onBack: () => boolean): () => void {
  const { href } = location;
  let isHeld = false;
  let isGone = false;
  const follow = () => {
    if (isOnTop() || location.href !== href || [...dialogs].at(-1) !== onBack) return;
    const nested = dialogs.size > 1;
    if (onBack() || nested) putOnTop();
  };
  // The entry of the one before may still be on its way out.
  const hold = async () => {
    let previous;
    do {
      previous = leaving;
      await previous;
    } while (previous !== leaving);
    if (isGone) return;
    isHeld = true;
    dialogs.add(onBack);
    // It is there already after a reload.
    if (!isOnTop()) putOnTop();
    addEventListener('popstate', follow);
  };
  void hold();
  return () => {
    isGone = true;
    dialogs.delete(onBack);
    removeEventListener('popstate', follow);
    if (!isHeld || dialogs.size || !isOnTop()) return;
    leaving = new Promise((resolve) => addEventListener('popstate', resolve, { once: true }));
    history.back();
  };
}

/**
 * Call this before a dialog opens. What it returns waits until the entry of that dialog is gone, which is a while after
 * the dialog itself, so that what comes next is about the page again.
 */
export function followTop(): () => Promise<void> {
  const wasOnTop = isOnTop();
  return async () => {
    while (!wasOnTop && isOnTop()) await new Promise((resolve) => addEventListener('popstate', resolve, { once: true }));
  };
}

/** False for a click that asks the browser for a new tab or window. */
export const isPlainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey;

export function useUrl(): URL {
  const [{ href }, setPlace] = useState(() => {
    if (multipleHomes) history.replaceState(history.state, '', tabAddress(location.href));
    return { href: pageUrl().href, visit };
  });
  useEffect(() => {
    const update = () => setPlace({ href: pageUrl().href, visit });
    const goBack = () => {
      visit++;
      update();
    };
    const linkOf = (event: Event) => {
      const link = (event.target as Element).closest('a');
      return link && !link.target && link.origin === location.origin && !/^\/(files|auth|api)\//.test(link.pathname) ? link : null;
    };
    /** A new tab is loaded by the browser, which knows only the address. */
    const keepHousehold = (event: Event) => {
      const link = linkOf(event);
      if (link && multipleHomes) link.href = tabAddress(link.href);
    };
    const follow = (event: MouseEvent) => {
      const link = linkOf(event);
      if (!link) return;
      if (!isPlainClick(event)) return keepHousehold(event);
      event.preventDefault();
      const { pathname, search } = multipleHomes ? withoutHousehold(link.href) : link;
      navigate(pathname + search);
    };
    addEventListener('popstate', goBack);
    addEventListener(CHANGED, update);
    document.addEventListener('click', follow);
    document.addEventListener('pointerdown', keepHousehold);
    document.addEventListener('contextmenu', keepHousehold);
    return () => {
      removeEventListener('popstate', goBack);
      removeEventListener(CHANGED, update);
      document.removeEventListener('click', follow);
      document.removeEventListener('pointerdown', keepHousehold);
      document.removeEventListener('contextmenu', keepHousehold);
    };
  }, []);
  const url = new URL(href);
  if (privateQuery && url.searchParams.get('pairing') === privateQuery.id) url.searchParams.set('q', privateQuery.text);
  return url;
}
