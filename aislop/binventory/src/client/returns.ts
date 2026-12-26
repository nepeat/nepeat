import { SAVED } from './api.js';

/** Told to a page that may be out of date: something was saved in another tab, or the person comes back to it. */
export const RETURNED = 'binventory:returned';

const AWAY_AFTER = 30_000;
const TOGETHER = 100;

export function watchReturns() {
  const otherTabs = new BroadcastChannel('binventory:saved');
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let usedAt = Date.now();

  // Several of these happen at once when a tab is opened again.
  const tell = () => {
    if (document.visibilityState !== 'visible') return;
    waiting ??= setTimeout(() => {
      waiting = undefined;
      dispatchEvent(new Event(RETURNED));
    }, TOGETHER);
  };
  // A computer that shows the page all the time gets no other sign that someone is back from the shelf.
  const use = () => {
    const wasAway = Date.now() - usedAt > AWAY_AFTER;
    usedAt = Date.now();
    if (wasAway) tell();
  };

  addEventListener(SAVED, () => otherTabs.postMessage(null));
  otherTabs.addEventListener('message', tell);
  document.addEventListener('visibilitychange', tell);
  addEventListener('pageshow', (event) => event.persisted && tell());
  addEventListener('focus', tell);
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel']) {
    addEventListener(type, use, { capture: true, passive: true });
  }
}
