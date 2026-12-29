import { useEffect, useState } from 'preact/hooks';
import { Gone } from './api.js';

export const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

export function useMedia(query: string) {
  const [matches, set] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const change = () => set(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, [query]);
  return matches;
}

/** Keeps what it has when loading it again fails. `version` in the result is that of the data. */
export function useLoad<T>(key: string | undefined, version: number, load: (key: string) => Promise<T>) {
  const [state, set] = useState<{ key: string; version: number; data?: T; error?: string; gone?: boolean }>();
  useEffect(() => {
    if (!key) {
      set(undefined);
      return;
    }
    let active = true;
    void load(key).then(
      data => active && set({ key, version, data }),
      error => active && set(before => before?.data !== undefined && before.key === key && !(error instanceof Gone) ?
        { ...before, error: messageOf(error) } : { key, version, error: messageOf(error), gone: error instanceof Gone }),
    );
    return () => { active = false; };
  }, [key, version, load]);
  return state && key === state.key ? state : undefined;
}
