import { CHANGES_PATH } from '../shared/changes.js';
import { forAccount, inCurrentHousehold } from './account-storage.js';
import { api, checkSession, PAGE, SAVED } from './api.js';

/** Told to a page that may be out of date: something was saved elsewhere, or the person comes back to it. */
export const RETURNED = 'binventory:returned';

const AWAY_AFTER = 30_000;
const TOGETHER = 100;

const CONNECT_WITHIN = 10_000;
/** The server sends something every 20 seconds. */
const SILENT_FOR = 50_000;
const FIRST_RETRY = 500;
const SLOWEST_RETRY = 15_000;
const SHOW_AFTER = 3_000;

export type Connection = 'online' | 'offline' | 'reconnecting';

const isSeen = () => document.visibilityState === 'visible';

/**
 * Hears from the server that something was saved on another device, while the page is seen. Whatever was missed
 * without a connection is made up for by telling the page once after each time it connects.
 */
function followServer(tell: () => void, showUpdate: (available: boolean) => void, showConnection: (state: Connection) => void) {
  const build = import.meta.env.VITE_BUILD || 'local';
  const address = inCurrentHousehold(`${location.origin.replace(/^http/, 'ws')}${CHANGES_PATH}?page=${PAGE}&build=${encodeURIComponent(build)}`);
  let socket: WebSocket | undefined;
  let retryIn = FIRST_RETRY;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let interrupted: ReturnType<typeof setTimeout> | undefined;

  const report = (connected = false) => {
    if (isSeen() && navigator.onLine && socket?.readyState !== WebSocket.OPEN) {
      interrupted ??= setTimeout(() => showConnection('reconnecting'), SHOW_AFTER);
      return;
    }
    clearTimeout(interrupted);
    interrupted = undefined;
    showConnection(connected || navigator.onLine ? 'online' : 'offline');
  };

  const leave = () => {
    clearTimeout(timer);
    const left = socket;
    socket = undefined;
    left?.close();
  };
  const connect = () => {
    leave();
    const opened = new WebSocket(address);
    socket = opened;
    report();
    const lose = () => {
      if (socket !== opened) return;
      leave();
      report();
      timer = setTimeout(connect, retryIn * (0.75 + Math.random() / 2));
      retryIn = Math.min(retryIn * 2, SLOWEST_RETRY);
    };
    const expectMore = (within: number) => {
      clearTimeout(timer);
      timer = setTimeout(lose, within);
    };
    expectMore(CONNECT_WITHIN);
    opened.onopen = () => {
      if (socket !== opened) return;
      report(true);
      expectMore(SILENT_FOR);
      tell();
    };
    opened.onmessage = ({ data }) => {
      if (socket !== opened) return;
      retryIn = FIRST_RETRY;
      expectMore(SILENT_FOR);
      if (data === 'changed') tell();
      else if (data === 'updated' || data === 'current') showUpdate(data === 'updated');
      else opened.send('here');
    };
    opened.onclose = (event) => {
      if (socket !== opened) return;
      if (event.code === 1008) void checkSession();
      if (event.code === 1006) void api.session().catch(() => undefined);
      lose();
    };
  };

  const follow = () => {
    retryIn = FIRST_RETRY;
    if (isSeen()) connect();
    else {
      leave();
      report();
    }
  };
  document.addEventListener('visibilitychange', follow);
  addEventListener('offline', () => report());
  addEventListener('online', follow);
  addEventListener('pagehide', leave);
  addEventListener('pageshow', (event) => event.persisted && follow());
  follow();
}

export function watchReturns(showUpdate: (available: boolean) => void, showConnection: (state: Connection) => void) {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let usedAt = Date.now();

  // Several of these happen at once when a tab is opened again.
  const tell = () => {
    if (!isSeen()) return;
    waiting ??= setTimeout(() => {
      waiting = undefined;
      if (isSeen()) dispatchEvent(new Event(RETURNED));
    }, TOGETHER);
  };
  // A computer that shows the page all the time gets no other sign that someone is back from the shelf.
  const use = () => {
    const wasAway = Date.now() - usedAt > AWAY_AFTER;
    usedAt = Date.now();
    if (wasAway) tell();
  };

  const nextDay = () => {
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    setTimeout(() => {
      tell();
      nextDay();
    }, midnight.getTime() - Date.now());
  };
  nextDay();

  if (typeof BroadcastChannel !== 'undefined') {
    const otherTabs = new BroadcastChannel(forAccount(SAVED));
    addEventListener(SAVED, () => otherTabs.postMessage(null));
    otherTabs.addEventListener('message', tell);
  }
  document.addEventListener('visibilitychange', tell);
  addEventListener('online', tell);
  addEventListener('pageshow', (event) => event.persisted && tell());
  addEventListener('focus', tell);
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel']) {
    addEventListener(type, use, { capture: true, passive: true });
  }
  followServer(tell, showUpdate, showConnection);
}
