import { forAccount } from './account-storage.js';
import { keepDrafts, RELOADING } from './reload.js';

const installed = typeof document !== 'undefined' && document.documentElement.classList.contains('standalone');
const prefix = forAccount('form-backup:');
const day = 24 * 60 * 60 * 1000;

function backup(key: string) {
  const text = localStorage.getItem(key);
  if (!text) return null;
  const end = text.indexOf(':');
  if (end > 0 && Number(text.slice(0, end)) > Date.now()) return text.slice(end + 1);
  localStorage.removeItem(key);
  return null;
}

const active = new Map<string, string>();
function clear(key: string) {
  const saved = active.get(key);
  if (!saved) return;
  active.delete(key);
  try {
    if (installed && localStorage.getItem(prefix + key) === saved) localStorage.removeItem(prefix + key);
    if (sessionStorage.getItem(key) === saved) sessionStorage.removeItem(key);
  } catch {
    return;
  }
}

if (typeof document !== 'undefined') {
  const visible = () => active.forEach((_, key) => clear(key));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') keepDrafts();
    else visible();
  });
  addEventListener('pagehide', keepDrafts);
  addEventListener('pageshow', (event) => { if (event.persisted) visible(); });
  if (installed) {
    try {
      for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) backup(key);
    } catch {}
  }
}

export function takeDraft<T>(key: string): T | undefined {
  try {
    const session = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    const text = session ?? (installed && backup(prefix + key));
    if (installed) localStorage.removeItem(prefix + key);
    if (text) return JSON.parse(text) as T;
  } catch {
    return;
  }
}

export function watchDraft(key: string, read: () => unknown) {
  const keep = () => {
    const value = read();
    if (value === undefined) return clear(key);
    const text = JSON.stringify(value);
    if (installed) {
      try {
        const saved = `${Date.now() + day}:${text}`;
        localStorage.setItem(prefix + key, saved);
        active.set(key, saved);
        return;
      } catch {}
    }
    try {
      sessionStorage.setItem(key, text);
      active.set(key, text);
    } catch {}
  };
  addEventListener(RELOADING, keep);
  return () => {
    removeEventListener(RELOADING, keep);
    clear(key);
  };
}
