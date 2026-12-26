import { useEffect, useState } from 'preact/hooks';
import { SOCKET_PATH } from '../../shared/printing.js';
import { api } from '../api.js';
import { startAgent, type Agent, type AgentState } from './agent.js';
import { chooseUsbPrinter, openUsbPrinter } from './usb.js';

const KEY = 'printing-computer';
const LOCK = 'binventory-printer';

interface Settings {
  id: string;
  name: string;
  /** A printer was chosen in this browser. */
  hasPrinter: boolean;
  takesJobs: boolean;
}

export interface ComputerState extends AgentState {
  settings: Settings;
  /** Another tab of this browser has the printer. This one takes over when that one is closed. */
  isWaitingForTab: boolean;
}

function readSettings(): Settings {
  const system = /Mac/.test(navigator.userAgent) ? 'Mac' : /Windows/.test(navigator.userAgent) ? 'Windows computer' : 'Computer';
  const initial = { name: system, hasPrinter: false, takesJobs: false };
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
      address: `${location.origin.replace(/^http/, 'ws')}${SOCKET_PATH}`,
      openPrinter: openUsbPrinter,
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
  saveSettings({ hasPrinter: true });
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
