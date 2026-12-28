import { useEffect, useState } from 'preact/hooks';
import { SOCKET_PATH } from '../../shared/printing.js';
import { SHORT_FEED_LIMIT } from '../../shared/tspl.js';
import { api } from '../api.js';
import { forAccount, inCurrentHousehold } from '../account-storage.js';
import { startAgent, type Agent, type AgentState } from './agent.js';
import { chooseUsbPrinter, openUsbPrinter } from './usb.js';

const KEY = forAccount('printing-computer');
const LOCK = 'binventory-printer';

interface Settings {
  id: string;
  name: string;
  /** A printer was chosen in this browser. */
  hasPrinter: boolean;
  takesJobs: boolean;
  /** The printer's own feed limit, while this computer keeps a shorter one in it. */
  feedLimitBefore: number | null;
}

export interface ComputerState extends AgentState {
  settings: Settings;
  /** Another tab of this browser has the printer. This one takes over when that one is closed. */
  isWaitingForTab: boolean;
}

function readSettings(): Settings {
  const system = /Mac/.test(navigator.userAgent) ? 'Mac' : /Windows/.test(navigator.userAgent) ? 'Windows computer' : 'Computer';
  const initial = { name: system, hasPrinter: false, takesJobs: false, feedLimitBefore: null };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    return { ...initial, ...saved, id: saved.id ?? crypto.randomUUID() };
  } catch {
    return { ...initial, id: crypto.randomUUID() };
  }
}

const IDLE: AgentState = { printer: null, problem: null, printing: null, isOnline: false };
const CHANGED = new EventTarget();
let state: ComputerState = { ...IDLE, settings: readSettings(), isWaitingForTab: false };
let agent: Agent | undefined;
let release: AbortController | undefined;

export const canUsePrinter = 'usb' in navigator && 'locks' in navigator;

function change(part: Partial<ComputerState>) {
  state = { ...state, ...part };
  CHANGED.dispatchEvent(new Event('change'));
}

function saveSettings(part: Partial<Settings>) {
  const settings = { ...state.settings, ...part };
  localStorage.setItem(KEY, JSON.stringify(settings));
  change({ settings });
}

const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
  if (state.printing) event.preventDefault();
};

function start() {
  if (release) return;
  const mine = new AbortController();
  release = mine;
  change({ isWaitingForTab: true });
  const work = async () => {
    // The tab that had the printer before may have changed them.
    change({ settings: readSettings(), isWaitingForTab: false });
    if (!state.settings.hasPrinter) return void (release = undefined);
    const running = startAgent({
      computer: state.settings.id,
      name: () => state.settings.name,
      address: inCurrentHousehold(`${location.origin.replace(/^http/, 'ws')}${SOCKET_PATH}`),
      openPrinter: openUsbPrinter,
      feedLimit: () => (state.settings.feedLimitBefore === null ? null : SHORT_FEED_LIMIT),
      onChange: change,
      onRefused: () => void api.session().catch(() => undefined),
    });
    agent = running;
    navigator.usb.addEventListener('connect', running.look);
    navigator.usb.addEventListener('disconnect', running.look);
    addEventListener('beforeunload', warnBeforeLeaving);
    running.takeJobs(state.settings.takesJobs);
    await new Promise((resolve) => mine.signal.addEventListener('abort', resolve));
    await running.stop();
    navigator.usb.removeEventListener('connect', running.look);
    navigator.usb.removeEventListener('disconnect', running.look);
    removeEventListener('beforeunload', warnBeforeLeaving);
  };
  navigator.locks.request(LOCK, { signal: mine.signal }, work).catch(() => undefined);
}

function stop() {
  release?.abort();
  release = undefined;
  agent = undefined;
  change({ ...IDLE, isWaitingForTab: false });
}

/** Continues after a reload if a printer was connected in this browser before. */
export function resumePrinting() {
  if (canUsePrinter && state.settings.hasPrinter) start();
}

export async function connectPrinter() {
  if (!(await chooseUsbPrinter())) return;
  saveSettings({ hasPrinter: true, feedLimitBefore: null });
  if (agent) agent.look();
  else start();
}

export async function forgetPrinter() {
  saveSettings({ hasPrinter: false, takesJobs: false });
  stop();
  for (const device of await navigator.usb.getDevices()) await device.forget();
}

export function takeJobs(takesJobs: boolean) {
  saveSettings({ takesJobs });
  agent?.takeJobs(takesJobs);
}

export const renameComputer = (name: string) => saveSettings({ name });
export const printTestLabel = () => agent?.test();
export const readPrinter = () => agent?.readPrinter();
export const continuePrinter = () => agent?.continue();

const notTaken = (now: number | null) =>
  new Error(now === null ? 'The printer did not say whether it took the limit' : `The printer did not take the limit. It is ${now} dots`);

export async function shortenFeed() {
  const limit = await agent?.setFeedLimit(SHORT_FEED_LIMIT, (before) =>
    saveSettings({ feedLimitBefore: state.settings.feedLimitBefore ?? before }),
  );
  if (!limit || limit.after === SHORT_FEED_LIMIT) return;
  if (limit.after === limit.before) saveSettings({ feedLimitBefore: null });
  throw notTaken(limit.after);
}

export async function restoreFeed(dots: number) {
  const limit = await agent?.setFeedLimit(dots, () => undefined);
  if (!limit) return;
  if (limit.after !== dots) throw notTaken(limit.after);
  saveSettings({ feedLimitBefore: null });
}

export function useComputer(): ComputerState {
  const [current, setCurrent] = useState(state);
  useEffect(() => {
    const update = () => setCurrent(state);
    update();
    CHANGED.addEventListener('change', update);
    return () => CHANGED.removeEventListener('change', update);
  }, []);
  return current;
}
