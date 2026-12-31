import { messageOf } from '@aislop/frontend/events';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { forAccount, withoutHousehold } from './account-storage.js';
import { takeDraft, watchDraft } from './draft-storage.js';
import { keepDrafts } from './reload.js';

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
 * Like useState for something that is typed or chosen, and keeps it when the page goes away. `read` takes what
 * was kept, which may be from an older version of the app.
 */
export function useDraft<T>(name: string | null, initial: T, read = (kept: T) => fillIn(initial, kept), write = (value: T) => value) {
  const { pathname, search } = withoutHousehold(location.href);
  const key = name && forAccount(`draft:${pathname}${search}:${name}`);
  const [value, setValue] = useState<T>(() => {
    const kept = key ? takeDraft<{ value: T }>(key) : undefined;
    return kept ? read(kept.value) : initial;
  });
  const latest = useRef(value);
  latest.current = value;
  useLayoutEffect(() => key ? watchDraft(key, () => ({ value: write(latest.current) })) : undefined, [key]);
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
