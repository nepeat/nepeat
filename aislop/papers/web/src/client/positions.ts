import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Catalog } from '../shared/types.js';
import type { Selection, View } from './history.js';
import { phoneScroller } from './installed.js';

/**
 * The months above one that was jumped to are drawn just after, and get higher. Safari does not make up for that by
 * itself. This ends as soon as somebody moves on, or after a second. A busy browser may draw nothing in that time, so
 * some frames must have passed as well.
 */
function holdStill(month: HTMLElement, scroller: () => Element) {
  const place = () => month.getBoundingClientRect().top;
  const depth = () => place() + scroller().scrollTop;
  let top = place();
  let known = depth();
  const end = performance.now() + 1000;
  let left = 10;
  let frame = requestAnimationFrame(look);
  function correct() {
    if (!frame) return;
    if (!month.offsetParent) return stop();
    if (Math.abs(depth() - known) < 1) {
      // Somebody scrolled without one of the events below, for example with the scroll bar: that place counts from now on.
      if (Math.abs(place() - top) >= 2) top = place();
      return;
    }
    known = depth();
    scroller().scrollTop += place() - top;
  }
  function look() {
    correct();
    if (!frame) return;
    if (--left > 0 || performance.now() < end) frame = requestAnimationFrame(look);
    else stop();
  }
  const events = ['wheel', 'touchmove', 'keydown', 'pointerdown'];
  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
    for (const event of events) window.removeEventListener(event, moved, true);
  }
  // A finger that goes along the years jumps again and again, and does not scroll.
  const moved = ({ target }: Event) => { if (!(target instanceof Element && target.closest('.strip'))) stop(); };
  for (const event of events) window.addEventListener(event, moved, { capture: true, passive: true });
  return { stop, correct };
}

export function usePositions({ head, list, wide, room, catalog, screen, view, selected }: {
  head: RefObject<HTMLElement | null>; list: RefObject<HTMLElement | null>; wide: boolean; room: number;
  catalog: Catalog; screen: string; view: View; selected?: Selection;
}) {
  const [seen, setSeen] = useState(catalog.today.slice(0, 7));
  const [goal, setGoal] = useState<string>();
  const positions = useRef(new Map<string, number>());
  const target = useRef<string | undefined>(undefined);
  const scroller = () => wide ? list.current! : phoneScroller();
  useLayoutEffect(() => {
    if (view !== 'unsure') scroller().scrollTop = positions.current.get(screen) ?? 0;
  }, [screen, wide]);

  /** Where the paper stood when it was opened. The list is narrower beside it, and is put back when it closes. */
  const mark = useRef<{ screen: string; id: string; y?: number; top: number } | undefined>(undefined);
  const moved = useRef(false);
  const until = useRef(0);
  const placeOf = (id: string) => {
    const all = [...list.current!.querySelectorAll<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)];
    return all.find(node => node.offsetParent)?.getBoundingClientRect();
  };
  function hold(next?: Selection) {
    if (next) {
      const y = placeOf(next.id)?.top;
      if (selected) moved.current ||= next.id !== selected.id;
      else {
        mark.current = { screen, id: next.id, y, top: scroller().scrollTop };
        moved.current = false;
      }
    } else if (selected) {
      until.current = performance.now() + 500;
      if (!moved.current) return;
      const { top, bottom } = wide ? list.current!.getBoundingClientRect() : { top: 0, bottom: innerHeight };
      const isIn = (box?: DOMRect) => !!box?.height && box.bottom > top && box.top < bottom;
      const id = isIn(placeOf(selected.id)) ? selected.id :
        [...list.current!.querySelectorAll<HTMLElement>('[data-id]')].find(node => isIn(node.getBoundingClientRect()))?.dataset.id;
      mark.current = id ? { screen, id, y: placeOf(id)!.top, top: scroller().scrollTop } : undefined;
    }
  }
  useLayoutEffect(() => {
    const goal = mark.current;
    if (selected || goal?.screen !== screen || performance.now() > until.current) return;
    const library = wide && view === 'library' ? list.current : null;
    library?.style.setProperty('overflow-anchor', 'none');
    const y = placeOf(goal.id)?.top;
    if (y === undefined || goal.y === undefined) scroller().scrollTop = goal.top;
    else scroller().scrollTop += y - goal.y;
    if (!library) return;
    const release = () => library.style.removeProperty('overflow-anchor');
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(release); });
    return () => {
      cancelAnimationFrame(frame);
      release();
    };
  }, [selected, room, screen]);
  useEffect(() => {
    const node = list.current!;
    const move = (e: Event) => {
      if (e instanceof KeyboardEvent && ['Escape', 'Enter', '/'].includes(e.key) || e.type === 'pointerdown' && e.target !== node) return;
      moved.current = true;
      until.current = 0;
    };
    const events = ['wheel', 'touchmove', 'keydown', 'pointerdown'];
    for (const event of events) node.addEventListener(event, move, { passive: true });
    return () => events.forEach(event => node.removeEventListener(event, move));
  }, []);

  const held = useRef<ReturnType<typeof holdStill>>(undefined);
  useLayoutEffect(() => {
    const key = target.current;
    if (view !== 'time') return held.current?.stop();
    if (!key) return;
    target.current = undefined;
    held.current?.stop();
    const dest = [...list.current!.querySelectorAll<HTMLElement>('[data-month]')].find(el => el.dataset.month! <= key);
    if (key > catalog.today.slice(0, 7)) return void (scroller().scrollTop = 0);
    const month = dest ?? [...list.current!.querySelectorAll<HTMLElement>('[data-month]')].at(-1);
    if (!month) return;
    month.scrollIntoView({ block: 'start' });
    held.current = holdStill(month, scroller);
  });
  useEffect(() => () => held.current?.stop(), []);

  useLayoutEffect(() => {
    if (!selected) return;
    const entries = [...list.current!.querySelectorAll<HTMLElement>(`[data-id="${CSS.escape(selected.id)}"]`)];
    entries.find(entry => entry.offsetParent)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected, wide, catalog]);

  const opened = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const before = opened.current;
    opened.current = selected?.id;
    if (selected || !before || document.activeElement !== document.body) return;
    const cards = [...list.current!.querySelectorAll<HTMLElement>(`[data-id="${CSS.escape(before)}"] > .over`)];
    cards.find(card => card.offsetParent)?.focus({ preventScroll: true });
  }, [selected]);

  useEffect(() => {
    const watch = () => {
      if (view !== 'time') return;
      held.current?.correct();
      const y = head.current!.getBoundingClientRect().bottom + 40;
      const months = list.current!.querySelectorAll<HTMLElement>('[data-month]');
      let key = catalog.today.slice(0, 7);
      for (const month of months) {
        if (month.getBoundingClientRect().top > y) break;
        key = month.dataset.month!;
      }
      setSeen(key);
    };
    const node = wide ? list.current! : window;
    const desk = list.current!.parentElement!;
    node.addEventListener('scroll', watch);
    desk.addEventListener('scroll', watch);
    watch();
    return () => {
      node.removeEventListener('scroll', watch);
      desk.removeEventListener('scroll', watch);
    };
  }, [wide, view, catalog]);

  function remember() {
    if (view !== 'unsure') positions.current.set(screen, scroller().scrollTop);
  }
  function leave(reset: boolean) {
    remember();
    until.current = 0;
    if (reset && !target.current) scroller().scrollTop = 0;
  }
  function travel(key: string) {
    target.current = key;
    setGoal(key);
    setSeen(key);
  }
  return { seen, goal, travel, remember, hold, leave };
}
