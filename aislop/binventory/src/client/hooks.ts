import { messageOf } from '@aislop/frontend/events';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { forAccount, withoutHousehold } from './account-storage.js';
import { keepDrafts, RELOADING } from './reload.js';

export { messageOf };

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const running = useRef(false);
  const run = async (work: () => Promise<unknown>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export function useRepeatedSave(name: string) {
  const [key, setKey] = useDraft(name, crypto.randomUUID());
  return async <T>(save: (key: string) => Promise<T>) => {
    const result = await save(key);
    setKey(crypto.randomUUID());
    return result;
  };
}

export function usePendingSaves(name: string, targets: string[]) {
  const [requests] = useDraft<Record<string, string>>(name, {});
  useLayoutEffect(() => {
    for (const target of Object.keys(requests)) {
      if (!targets.includes(target)) delete requests[target];
    }
  }, [requests, targets]);
  return async (target: string, save: (key: string) => Promise<unknown>) => {
    const key = requests[target] ??= crypto.randomUUID();
    await save(key);
    delete requests[target];
  };
}

/** Reloads the page and keeps what is typed in it. */
export function reloadPage() {
  keepDrafts();
  location.reload();
}

/** An older version of the app may have kept the value, without the fields that are new in this one. */
export const fillIn = <T>(initial: T, kept: T): T =>
  kept && typeof kept === 'object' && !Array.isArray(kept) ? { ...initial, ...kept } : kept;

/**
 * Like useState for something that is typed or chosen, and keeps it when the app asks for a reload. `read` takes what
 * was kept, which may be from an older version of the app.
 */
export function useDraft<T>(name: string, initial: T, read = (kept: T) => fillIn(initial, kept)) {
  const { pathname, search } = withoutHousehold(location.href);
  const key = forAccount(`draft:${pathname}${search}:${name}`);
  const [value, setValue] = useState<T>(() => {
    const kept = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    if (kept === null) return initial;
    return read((JSON.parse(kept) as { value: T }).value);
  });
  const latest = useRef(value);
  latest.current = value;
  useLayoutEffect(() => {
    const keep = () => sessionStorage.setItem(key, JSON.stringify({ value: latest.current }));
    addEventListener(RELOADING, keep);
    return () => removeEventListener(RELOADING, keep);
  }, [key]);
  return [value, setValue] as const;
}

export function useSaved<T>(name: string, initial: T) {
  const key = forAccount(name);
  const [value, setValue] = useState<T>(() => {
    try {
      return { ...initial, ...(JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<T>) };
    } catch {
      return initial;
    }
  });
  const save = (next: T) => {
    setValue(() => next);
    localStorage.setItem(key, JSON.stringify(next));
  };
  return [value, save] as const;
}
