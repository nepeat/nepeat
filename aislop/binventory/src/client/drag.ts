import { floorOfPage, scrollerOf } from './wide/kept-place.js';

/** A finger that holds still this long picks a place up. It is shorter than the wait for the phone's own menu. */
const HOLD = 400;
const STEADY = 10;
const PULL = 5;
/** How long the pointer rests on a folded place before it opens. */
const REST = 600;
const EDGE = 56;
const PIXELS_PER_MS = 0.8;
const LONGEST_FRAME = 50;

export interface Point {
  x: number;
  y: number;
}

/** The code of the place under the pointer, null for the top level, undefined outside of the tree. */
export type Spot = string | null | undefined;

export interface DragHandlers {
  /** Returns false if this place stays where it is. */
  onLift: (code: string, isTouch: boolean) => boolean;
  /** Called for every frame, also when only the tree has moved. */
  onMove: (point: Point, spot: Spot) => void;
  onRest: (code: string) => void;
  /** Without a spot, the drag was given up. */
  onDrop: (spot: Spot) => void;
}

interface Press {
  id: number;
  code: string;
  isTouch: boolean;
  start: Point;
  at: Point;
  state: 'waiting' | 'lifted' | 'refused';
}

const pointOf = ({ clientX, clientY }: PointerEvent): Point => ({ x: clientX, y: clientY });

function spotAt(tree: HTMLElement, { x, y }: Point): Spot {
  const hit = document.elementFromPoint(x, y);
  if (hit?.closest('.top-level')) return null;
  if (!hit || !tree.contains(hit)) return undefined;
  const row = hit.closest<HTMLElement>('.branch') ?? rowBeside(tree, { x, y });
  return row?.dataset['place'];
}

/** In front of a place that is further in, its line still counts. The tree can have two columns. */
function rowBeside(tree: HTMLElement, { x, y }: Point): HTMLElement | undefined {
  const isOnLine = (row: HTMLElement) => {
    const { top, right, bottom } = row.getBoundingClientRect();
    return top <= y && y < bottom && x <= right;
  };
  const rows = [...tree.querySelectorAll<HTMLElement>('.branch')].filter(isOnLine);
  return rows.sort((a, b) => a.getBoundingClientRect().right - b.getBoundingClientRect().right)[0];
}

function scrollNearEdge(tree: HTMLElement, { x, y }: Point, time: number) {
  const scroller = scrollerOf(tree.parentElement!);
  const box = scroller.getBoundingClientRect();
  if (x < box.left || x > box.right) return;
  const top = Math.max(0, box.top);
  const bottom = Math.min(floorOfPage(), scroller === document.scrollingElement ? Infinity : box.bottom);
  const depth = Math.max(0, y - (bottom - EDGE)) - Math.max(0, top + EDGE - y);
  const step = Math.max(-1, Math.min(1, depth / EDGE)) * PIXELS_PER_MS * time;
  scroller.scrollTop += Math.sign(step) * Math.ceil(Math.abs(step));
}

/** The click at the end of a drag must not open anything. One from the keyboard has no detail. */
const swallow = (event: MouseEvent) => {
  if (event.detail === 0) return;
  event.preventDefault();
  event.stopPropagation();
};

/** Watches a tree for places that are dragged with the mouse, or held and then dragged with a finger. */
export function watchDrags(tree: HTMLElement, handlers: DragHandlers): () => void {
  const watching = new AbortController();
  let press: Press | undefined;
  let pressing = new AbortController();
  let hold: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;

  const end = (spot?: Spot) => {
    const wasLifted = press?.state === 'lifted';
    press = undefined;
    clearTimeout(hold);
    cancelAnimationFrame(frame);
    pressing.abort();
    if (wasLifted) handlers.onDrop(spot);
  };

  const follow = () => {
    let spot: Spot;
    let since = 0;
    let last = performance.now();
    const step = (time: number) => {
      if (!press) return;
      scrollNearEdge(tree, press.at, Math.min(LONGEST_FRAME, Math.max(0, time - last)));
      last = time;
      const next = spotAt(tree, press.at);
      if (next !== spot) {
        spot = next;
        since = time;
      } else if (spot && time - since > REST) {
        since = Infinity;
        handlers.onRest(spot);
      }
      handlers.onMove(press.at, spot);
      frame = requestAnimationFrame(step);
    };
    step(last);
  };

  const lift = () => {
    if (!press) return;
    press.state = handlers.onLift(press.code, press.isTouch) ? 'lifted' : 'refused';
    if (press.isTouch) navigator.vibrate?.(30);
    addEventListener('click', swallow, { capture: true });
    addEventListener('pointerdown', () => removeEventListener('click', swallow, { capture: true }), { capture: true, once: true });
    if (press.state === 'lifted') follow();
  };

  const move = (event: PointerEvent) => {
    if (event.pointerId !== press?.id) return;
    press.at = pointOf(event);
    if (!press.isTouch && event.buttons === 0) return end();
    if (press.state !== 'waiting') return;
    const distance = Math.hypot(press.at.x - press.start.x, press.at.y - press.start.y);
    if (!press.isTouch && distance > PULL) lift();
    if (press?.isTouch && distance > STEADY) end();
  };

  const start = (event: PointerEvent) => {
    // A second finger zooms.
    if (press) return press.state === 'waiting' ? end() : undefined;
    const row = (event.target as Element).closest('.branch > a')?.parentElement;
    if (!row?.dataset['place'] || !event.isPrimary || event.button !== 0 || event.ctrlKey) return;
    const at = pointOf(event);
    press = { id: event.pointerId, code: row.dataset['place'], isTouch: event.pointerType !== 'mouse', start: at, at, state: 'waiting' };
    if (press.isTouch) hold = setTimeout(lift, HOLD);

    pressing = new AbortController();
    const { signal } = pressing;
    addEventListener('pointermove', move, { signal });
    addEventListener('pointerup', (event) => event.pointerId === press?.id && end(spotAt(tree, pointOf(event))), { signal });
    addEventListener('pointercancel', (event) => event.pointerId === press?.id && end(), { signal });
    addEventListener('blur', () => end(), { signal });
    addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape' || press?.state !== 'lifted') return;
        event.preventDefault();
        event.stopPropagation();
        end();
      },
      { signal, capture: true },
    );
  };

  const { signal } = watching;
  tree.addEventListener('pointerdown', start, { signal });
  // The browser drags links by itself, and opens a menu for a link that is held.
  tree.addEventListener('dragstart', (event) => event.preventDefault(), { signal });
  tree.addEventListener('contextmenu', (event) => press?.isTouch && event.preventDefault(), { signal });
  // Safari scrolls on unless it knew about this listener before the finger came down.
  tree.addEventListener('touchmove', (event) => press?.state === 'lifted' && event.preventDefault(), { signal, passive: false });
  return () => {
    end();
    watching.abort();
  };
}
