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

/** The ID of the place under the pointer, null for the top level, undefined outside of the tree. */
export type Spot = string | null | undefined;

export interface DragHandlers {
  /** Returns false if this place stays where it is. */
  onLift: (id: string, isTouch: boolean) => boolean;
  /** Called for every frame, also when only the tree has moved. */
  onMove: (point: Point, spot: Spot) => void;
  onRest: (id: string) => void;
  /** Without a spot, the drag was given up. */
  onDrop: (spot: Spot) => void;
}

interface Press {
  id: number;
  code: string;
  isTouch: boolean;
  start: Point;
  at: Point;
  state: 'waiting' | 'held' | 'dragging' | 'refused';
}

const pointOf = ({ clientX, clientY }: PointerEvent): Point => ({ x: clientX, y: clientY });

function sourceAt(tree: HTMLElement, { x, y }: Point) {
  const link = document.elementFromPoint(x, y)?.closest('.branch > a:not(.date-hint)');
  return link && tree.contains(link) ? link.parentElement?.dataset['place'] : undefined;
}

function spotAt(tree: HTMLElement, { x, y }: Point): Spot {
  const hit = document.elementFromPoint(x, y);
  if (hit?.closest('.top-level')) return null;
  if (!hit || !tree.contains(hit)) return undefined;
  const row = hit.closest<HTMLElement>('.branch') ?? rowBeside(tree, { x, y });
  return row?.dataset['place'];
}

/** In front of a place that is further in, its line still counts. */
function rowBeside(tree: HTMLElement, { y }: Point): HTMLElement | undefined {
  return [...tree.querySelectorAll<HTMLElement>('.branch')].find((row) => {
    const { top, bottom } = row.getBoundingClientRect();
    return top <= y && y < bottom;
  });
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

  const lifted = () => press?.state === 'held' || press?.state === 'dragging';
  const end = (spot?: Spot) => {
    const wasLifted = lifted();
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
    addEventListener('click', swallow, { capture: true });
    addEventListener('pointerdown', () => removeEventListener('click', swallow, { capture: true }), { capture: true, once: true });
    if (sourceAt(tree, press.isTouch ? press.at : press.start) !== press.code) return end();
    if (press.isTouch) navigator.vibrate?.(30);
    if (!handlers.onLift(press.code, press.isTouch)) {
      press.state = 'refused';
    } else if (press.isTouch) {
      press.state = 'held';
      press.start = press.at;
      handlers.onMove(press.at, press.code);
    } else {
      press.state = 'dragging';
      follow();
    }
  };

  const move = (event: PointerEvent) => {
    if (event.pointerId !== press?.id) return;
    press.at = pointOf(event);
    if (!press.isTouch && event.buttons === 0) return end();
    if (press.state !== 'waiting' && press.state !== 'held') return;
    const distance = Math.hypot(press.at.x - press.start.x, press.at.y - press.start.y);
    if (!press.isTouch) {
      if (distance > PULL) lift();
    } else if (distance > STEADY) {
      if (press.state === 'waiting') return end();
      press.state = 'dragging';
      follow();
    }
  };

  const start = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || event.ctrlKey) return;
    const at = pointOf(event);
    const code = sourceAt(tree, at);
    if (!code) return;
    press = { id: event.pointerId, code, isTouch: event.pointerType !== 'mouse', start: at, at, state: 'waiting' };
    if (press.isTouch) hold = setTimeout(lift, HOLD);

    pressing = new AbortController();
    const { signal } = pressing;
    addEventListener('pointerdown', () => end(), { signal, capture: true });
    addEventListener('pointermove', move, { signal });
    addEventListener('pointerup', (event) => {
      if (event.pointerId === press?.id) end(press.state === 'dragging' ? spotAt(tree, pointOf(event)) : undefined);
    }, { signal });
    addEventListener('pointercancel', (event) => event.pointerId === press?.id && end(), { signal });
    addEventListener('lostpointercapture', (event) => event.pointerId === press?.id && end(), { signal });
    addEventListener('blur', () => end(), { signal });
    addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape' || !lifted()) return;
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
  tree.addEventListener('touchmove', (event) => lifted() && event.preventDefault(), { signal, passive: false });
  return () => {
    end();
    watching.abort();
  };
}
