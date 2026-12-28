import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { NotFound, Refused, SAVED } from './api.js';
import { forAccount, withoutHousehold } from './account-storage.js';
import { keepDrafts, RELOADING } from './reload.js';
import { RETURNED } from './returns.js';
import { currentVisit } from './router.js';
import { holdPlaces } from './wide/kept-place.js';

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const ASK_AGAIN_AFTER = [500, 2000, 5000];

export function useLoad<T>(load: () => Promise<T>, inputs: unknown[]) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const started = useRef(0);
  const shown = useRef(0);
  /** The visit that it was last loaded for. */
  const loadedFor = useRef(-1);
  const start = () => {
    loadedFor.current = currentVisit();
    return ++started.current;
  };
  const release = useRef<() => void>(undefined);
  /** An answer counts only if nothing that was asked later is shown already. */
  const isNews = (mine: number) => {
    if (mine <= shown.current) return false;
    shown.current = mine;
    return true;
  };
  const reload = useCallback(async () => {
    const mine = start();
    try {
      const loaded = await load();
      if (!isNews(mine)) return;
      setData(() => loaded);
      setError(undefined);
    } catch (failure) {
      if (!isNews(mine)) return;
      if (failure instanceof NotFound) setData(undefined);
      setError(messageOf(failure));
    }
  }, inputs);
  /**
   * Keeps the view on transient failures, but not when the record was deleted. Nothing else says that the view is old
   * by now, so it asks again, unless something was asked later.
   */
  const refresh = useCallback(async () => {
    const mine = start();
    for (const wait of [...ASK_AGAIN_AFTER, null]) {
      try {
        const loaded = await load();
        if (!isNews(mine)) return;
        release.current = holdPlaces();
        setData(() => loaded);
        setError(undefined);
        return;
      } catch (failure) {
        if (failure instanceof NotFound && isNews(mine)) {
          setData(undefined);
          setError(failure.message);
        }
        if (failure instanceof Refused || wait === null) return;
        await new Promise((done) => setTimeout(done, wait));
        if (mine !== started.current) return;
      }
    }
  }, inputs);
  useLayoutEffect(() => {
    release.current?.();
    release.current = undefined;
  }, [data]);
  useEffect(() => {
    shown.current = started.current;
    void reload();
  }, [reload]);
  useEffect(() => () => void started.current++, []);
  return { data, error, reload, refresh, loadedFor };
}

/**
 * Like useLoad, and loads again after anything is saved, here or elsewhere, when the person comes back, and with
 * every visit to a page, because lists stay open from one page to the next. For everything that shows what is saved.
 * A form and a running count load once, so that nothing changes under the person who fills them in.
 */
export function useLive<T>(load: () => Promise<T>, inputs: unknown[], after: readonly string[] = [SAVED, RETURNED]) {
  const { refresh, loadedFor, ...loaded } = useLoad(load, inputs);
  const visit = currentVisit();
  useEffect(() => {
    if (loadedFor.current !== visit) void refresh();
  }, [visit]);
  useEffect(() => {
    const onChange = () => void refresh();
    for (const event of after) addEventListener(event, onChange);
    return () => {
      for (const event of after) removeEventListener(event, onChange);
    };
  }, [refresh]);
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

export function useRepeatedSave(name: string) {
  const [key, setKey] = useDraft(name, crypto.randomUUID());
  return async <T>(save: (key: string) => Promise<T>) => {
    const result = await save(key);
    setKey(crypto.randomUUID());
    return result;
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
