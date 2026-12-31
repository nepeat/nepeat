import { messageOf } from '@aislop/frontend/events';
import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Refused } from './api.js';

export { messageOf };

export async function poll<T>(load: () => Promise<T>) {
  for (let wait = 1000; ; wait = Math.min(2 * wait, 15000)) {
    await new Promise(resolve => setTimeout(resolve, wait));
    try {
      return await load();
    } catch (err) {
      if (err instanceof Refused) throw err;
    }
  }
}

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

export function useDeskKeys(search: RefObject<HTMLInputElement | null>, isOver: boolean, back: () => void) {
  const latest = useRef(back);
  latest.current = back;
  useEffect(() => {
    function press(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]') ||
        e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest('input, textarea, select'))) return;
      if (e.key === 'Escape') latest.current();
      if (e.key === '/' && !isOver) { e.preventDefault(); search.current?.focus(); }
    }
    window.addEventListener('keydown', press);
    return () => {
      window.removeEventListener('keydown', press);
    };
  }, [isOver]);
}
