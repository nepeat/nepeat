import { useEffect, useState } from 'preact/hooks';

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

export function useLoad<T>(key: string | undefined, version: number, load: (key: string) => Promise<T>) {
  const [state, set] = useState<{ key: string; version: number; data?: T; error?: string }>();
  useEffect(() => {
    if (!key) return;
    let active = true;
    void load(key).then(
      data => active && set({ key, version, data }),
      error => active && set({ key, version, error: messageOf(error) }),
    );
    return () => { active = false; };
  }, [key, version, load]);
  return state && key === state.key ? state : undefined;
}
