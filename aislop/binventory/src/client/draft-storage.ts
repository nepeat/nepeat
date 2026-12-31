import { accountId, forAccount } from './account-storage.js';
import { RELOADING } from './reload.js';

const installed = typeof document !== 'undefined' && document.documentElement.classList.contains('standalone');
const prefix = `form-backup:${accountId ?? '1'}:`;
const tab = forAccount('hidden form');
const day = 24 * 60 * 60 * 1000;
const readers = new Map<string, () => unknown>();
const active = new Map<string, string>();
let signedOut = false;

function readTab() {
  try {
    const text = sessionStorage.getItem(tab);
    sessionStorage.removeItem(tab);
    const [visit] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    if (text && (installed || visit?.type !== 'navigate' || (document as Document & { wasDiscarded?: boolean }).wasDiscarded)) {
      return new Map(JSON.parse(text) as [string, unknown][]);
    }
  } catch {}
  return new Map<string, unknown>();
}

const restored = readTab();

function backup(key: string) {
  const text = localStorage.getItem(key);
  if (!text) return null;
  const end = text.indexOf(':');
  if (end > 0 && Number(text.slice(0, end)) > Date.now()) return text.slice(end + 1);
  localStorage.removeItem(key);
  return null;
}

function clear(key: string) {
  const saved = active.get(key);
  if (!saved) return;
  active.delete(key);
  try {
    if (localStorage.getItem(prefix + key) === saved) localStorage.removeItem(prefix + key);
  } catch {
    return;
  }
}

function save(explicit: boolean) {
  if (signedOut) return;
  const hidden = new Map<string, unknown>();
  for (const [key, read] of readers) {
    const value = read();
    if (value === undefined) {
      clear(key);
      continue;
    }
    if (installed) {
      try {
        const saved = `${Date.now() + day}:${JSON.stringify(value)}`;
        localStorage.setItem(prefix + key, saved);
        active.set(key, saved);
        continue;
      } catch {}
    }
    if (explicit) {
      try { sessionStorage.setItem(key, JSON.stringify(value)); } catch {}
    } else hidden.set(key, value);
  }
  try {
    if (hidden.size) sessionStorage.setItem(tab, JSON.stringify([...hidden]));
    else sessionStorage.removeItem(tab);
  } catch {}
}

export function endDrafts() {
  signedOut = true;
  try {
    sessionStorage.removeItem(tab);
    for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key);
  } catch {}
}

if (typeof document !== 'undefined') {
  const visible = () => {
    active.forEach((_, key) => clear(key));
    try { sessionStorage.removeItem(tab); } catch {}
  };
  addEventListener(RELOADING, () => save(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') save(false);
    else visible();
  });
  addEventListener('pagehide', () => save(false));
  addEventListener('pageshow', (event) => { if (event.persisted) visible(); });
  if (installed) {
    try {
      for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) backup(key);
    } catch {}
  }
}

export function takeDraft<T>(key: string): T | undefined {
  const hidden = restored.get(key) as T | undefined;
  restored.delete(key);
  try {
    const session = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    const text = session ?? (installed && backup(prefix + key));
    if (installed) localStorage.removeItem(prefix + key);
    if (text) return JSON.parse(text) as T;
  } catch {
    return hidden;
  }
  return hidden;
}

export function watchDraft(key: string, read: () => unknown) {
  readers.set(key, read);
  return () => {
    if (readers.get(key) !== read) return;
    readers.delete(key);
    clear(key);
  };
}
