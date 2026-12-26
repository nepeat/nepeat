import { useEffect, useState } from 'preact/hooks';
import { keepList } from '../shared/addresses.js';

const CHANGED = 'binventory:navigate';

let visit = 0;
/** Grows with every step to a page, also to the one that is open already. The whole app is drawn again for each. */
export const currentVisit = () => visit;

export function navigate(address: string, { replace = false } = {}) {
  const to = keepList(new URL(location.href), address);
  if (to !== location.pathname + location.search) history[replace ? 'replaceState' : 'pushState'](null, '', to);
  if (!replace) visit++;
  dispatchEvent(new Event(CHANGED));
  if (!replace) scrollTo(0, 0);
}

/** False for a click that asks the browser for a new tab or window. */
export const isPlainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey;

export function useUrl(): URL {
  const [{ href }, setPlace] = useState({ href: location.href, visit });
  useEffect(() => {
    const update = () => setPlace({ href: location.href, visit });
    const goBack = () => {
      visit++;
      update();
    };
    const follow = (event: MouseEvent) => {
      const link = (event.target as Element).closest('a');
      if (!link || !isPlainClick(event) || link.target || link.origin !== location.origin) return;
      if (/^\/(files|auth|api)\//.test(link.pathname)) return;
      event.preventDefault();
      navigate(link.pathname + link.search);
    };
    addEventListener('popstate', goBack);
    addEventListener(CHANGED, update);
    document.addEventListener('click', follow);
    return () => {
      removeEventListener('popstate', goBack);
      removeEventListener(CHANGED, update);
      document.removeEventListener('click', follow);
    };
  }, []);
  return new URL(href);
}
