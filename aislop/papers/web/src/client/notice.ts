import { useEffect, useRef } from 'preact/hooks';

const stay = 6000;
const step = 250;

/**
 * Clears a notice that only confirms something. Give the returned props to its box. The time stands still while the
 * box is not on the screen, is touched or focused, or while what it offers is `busy`.
 */
export function useNotice(notice: object | undefined, clear: () => void, busy = false) {
  const box = useRef<HTMLDivElement>(null);
  const touched = useRef<EventTarget | null>(null);
  const latest = useRef({ clear, busy });
  latest.current = { clear, busy };
  useEffect(() => {
    if (!notice) return;
    let left = stay;
    const timer = setInterval(() => {
      const node = box.current;
      if (!node?.getClientRects().length || document.hidden || latest.current.busy ||
        touched.current === node || node.querySelector(':focus-visible')) return;
      left -= step;
      if (left <= 0) latest.current.clear();
    }, step);
    return () => clearInterval(timer);
  }, [notice]);
  return {
    ref: box,
    onPointerEnter: (e: PointerEvent) => { touched.current = e.currentTarget; },
    onPointerLeave: () => { touched.current = null; },
  };
}
