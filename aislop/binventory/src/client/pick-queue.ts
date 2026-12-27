import { useEffect, useState } from 'preact/hooks';
import type { PickMark } from '../shared/picks.js';
import { forAccount } from './account-storage.js';
import { api, Refused } from './api.js';
import { RETURNED } from './returns.js';

interface SavedMark {
  key: string;
  list: number;
  mark: PickMark;
  refusal?: string;
}

const prefix = forAccount('pick-mark:');
const changed = 'binventory:pick-queue';
const sending = new Set<string>();
let retry: ReturnType<typeof setTimeout> | undefined;

function pending() {
  const marks: SavedMark[] = [];
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const value = localStorage.getItem(key);
      if (value) marks.push(JSON.parse(value) as SavedMark);
    }
  } catch {
    return marks;
  }
  return marks;
}

function store(item: SavedMark) {
  localStorage.setItem(prefix + item.key, JSON.stringify(item));
  dispatchEvent(new Event(changed));
}

export function dismissMark(key: string) {
  localStorage.removeItem(prefix + key);
  dispatchEvent(new Event(changed));
}

async function deliver(item: SavedMark) {
  if (sending.has(item.key) || item.refusal) return;
  sending.add(item.key);
  try {
    await api.changePick(item.list, item.mark, item.key);
    dismissMark(item.key);
  } catch (error) {
    if (error instanceof Refused) store({ ...item, refusal: error.message });
    else retry ??= setTimeout(flush, 5000);
  } finally {
    sending.delete(item.key);
  }
}

function flush() {
  clearTimeout(retry);
  retry = undefined;
  for (const item of pending()) void deliver(item);
}

export function resumePicks() {
  addEventListener('online', flush);
  addEventListener(RETURNED, flush);
  flush();
}

export function queueMark(list: number, mark: PickMark) {
  const item = { key: crypto.randomUUID(), list, mark };
  try {
    store(item);
  } catch {
    throw new Error('This browser cannot save the tick. Free some storage and try again.');
  }
  void deliver(item);
}

export function usePendingMarks(list: number) {
  const [marks, set] = useState(pending);
  useEffect(() => {
    const refresh = () => set(pending());
    addEventListener(changed, refresh);
    addEventListener('storage', refresh);
    refresh();
    return () => {
      removeEventListener(changed, refresh);
      removeEventListener('storage', refresh);
    };
  }, []);
  return marks.filter((item) => item.list === list);
}
