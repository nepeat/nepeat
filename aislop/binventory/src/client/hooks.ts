import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { SAVED } from './api.js';

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useLoad<T>(load: () => Promise<T>, inputs: unknown[]) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const loaded = await load();
      if (mine !== latest.current) return;
      setData(() => loaded);
      setError(undefined);
    } catch (failure) {
      if (mine === latest.current) setError(messageOf(failure));
    }
  }, inputs);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, reload };
}

/** Like useLoad, and loads again after anything is saved. For lists that stay open next to a page. */
export function useLive<T>(load: () => Promise<T>, inputs: unknown[]) {
  const loaded = useLoad(load, inputs);
  const { reload } = loaded;
  useEffect(() => {
    addEventListener(SAVED, reload);
    return () => removeEventListener(SAVED, reload);
  }, [reload]);
  return loaded;
}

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

export function useSaved<T>(key: string, initial: T) {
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
