import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import type { Paper, Place } from '../shared/types.js';
import { api } from './api.js';
import { useRedaction, type Match } from './cover.js';
import type { Layout } from './covered-page.js';
import { Icon } from './icons.js';
import { find, fold, locate, PageText, redact, useSelected, wanted, whole, type Folded, type Hit } from './page-text.js';
import { leaf, Sheet } from './pages.js';
import { selectedText, sonnetLines, TextPage } from './text-view.js';
import { Dialog, DOUBLE_TAP, slider, small } from './ui.js';
import { client, queries, useServer } from './server.js';
import './viewer.css';

type Doc = Pick<Paper, 'id' | 'pages' | 'photos' | 'joined' | 'photoPages' | 'reread'>;
/** `jump`: the column goes there. Not when somebody moved on before it was found. */
type Spot = { page: number; index: number; jump: boolean };

const GAP = 12;
/** `part` of the page, or the pixels `down` to a hit in its text. */
type Target = { page: number; hit?: Hit; part?: number; down?: number };

/** Pages that pass by faster than this many screens a second are not loaded, nor until this long after. */
const FAST = 4, REST = 120;
/** Text comes when the column stood still for this long, which is longer than between two swipes. */
const STILL = 300;

const dialog = '@container viewer w-[min(60rem,100%-1.5rem)] flex-col overflow-hidden open:flex *:shrink-0 [&_.short]:hidden ' +
  '[&>header]:gap-2 [&>header]:select-none [&>header>h2]:m-0 [&>header>h2]:mr-auto [&>header>h2]:whitespace-nowrap ' +
  // There is more in the head than fits on a phone: first it gets shorter, then with redaction or on a very narrow one it takes two lines.
  '@max-[40rem]:[&>header>h2]:text-lg @max-[30rem]:[&_.long]:hidden @max-[30rem]:[&_.short]:inline';
const tall = 'h-dvh';
const withPhotos = `${tall} max-w-[44rem] @max-[24rem]:[&>header]:gap-0.5`;
const lines = '@max-[19rem]:[&>header]:grid @max-[19rem]:[&>header]:grid-cols-[1fr_auto_auto] @max-[19rem]:[&>header>:is(h2,.finder-button,button:last-child)]:row-start-1 ' +
  '@max-[19rem]:[&>header>a]:col-[2/-1] @max-[19rem]:[&_.versions>button]:flex-1';
const linesCovered = '@max-[24rem]:[&>header]:grid @max-[24rem]:[&>header]:gap-2 @max-[24rem]:[&>header]:grid-cols-[1fr_auto_auto] @max-[24rem]:[&>header>:is(h2,.finder-button,button:last-child)]:row-start-1 ' +
  '@max-[24rem]:[&>header>a]:col-[2/-1] @max-[24rem]:[&_.versions>button]:flex-1';
const versions = 'versions flex flex-none rounded-md bg-surface [&>button]:min-h-touch [&>button]:bg-transparent [&>button]:px-[0.8rem] [&>button]:py-2 [&>button:focus-visible]:z-1 [&>button[aria-pressed=true]]:bg-ink ' +
  '@max-[40rem]:[&>button]:px-2 @max-[40rem]:[&_.icon]:hidden @max-[30rem]:[&>button]:px-[0.35rem]';

const fit = { scale: 1, left: 0, top: 0 };
type Finger = Pick<Touch, 'clientX' | 'clientY'>;
type Tap = Finger & { at: number };
function fingers(a: Finger, b = a) {
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, span: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) };
}

function useZoom(box: RefObject<HTMLDivElement | null>) {
  const [zoom, set] = useState(fit);
  const outside = () => (window.visualViewport?.scale ?? 1) > 1;
  const [native, setNative] = useState(outside);
  const tap = useRef<Tap | undefined>(undefined);
  const start = useRef<Tap | undefined>(undefined);
  const pinch = useRef<ReturnType<typeof anchor> | undefined>(undefined);
  function anchor(point: ReturnType<typeof fingers>) {
    const rect = box.current!.firstElementChild!.getBoundingClientRect();
    const view = box.current!.getBoundingClientRect();
    const x = (point.x - rect.left) / zoom.scale, y = (point.y - rect.top) / zoom.scale;
    return (to: typeof point) => {
      const scale = point.span ? Math.max(1, Math.min(4, zoom.scale * to.span / point.span)) : zoom.scale === 1 ? 2.5 : 1;
      set({ scale, left: x * scale - (to.x - view.left), top: y * scale - (to.y - view.top) });
    };
  }
  function cancel() {
    pinch.current = start.current = tap.current = undefined;
  }
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const resize = () => {
      if (outside()) cancel();
      setNative(outside());
    };
    viewport?.addEventListener('resize', resize);
    return () => viewport?.removeEventListener('resize', resize);
  }, []);
  function onTouchStart(event: TouchEvent) {
    const { touches, target, timeStamp } = event;
    if (outside()) return cancel();
    if (touches.length === 1 && !(target as Element).closest('button, [role=button]')) {
      const { clientX, clientY } = touches[0]!;
      start.current = { at: timeStamp, clientX, clientY };
      return;
    }
    cancel();
    if (touches.length !== 2 || !event.cancelable) return;
    event.preventDefault();
    pinch.current = anchor(fingers(touches[0]!, touches[1]!));
  }
  function onTouchMove(event: TouchEvent) {
    const { touches } = event;
    if (pinch.current && touches.length === 2) {
      if (!event.cancelable || outside()) return cancel();
      event.preventDefault();
      pinch.current(fingers(touches[0]!, touches[1]!));
    } else if (start.current && fingers(start.current, touches[0]!).span > 10) cancel();
  }
  function onTouchEnd(event: TouchEvent) {
    const first = start.current, last = tap.current;
    cancel();
    if (!first || event.timeStamp - first.at > DOUBLE_TAP) return;
    if (last && first.at - last.at < DOUBLE_TAP && fingers(last, first).span < 32) {
      event.preventDefault();
      const point = fingers(first);
      anchor(point)(point);
    } else tap.current = first;
  }
  return { zoom, native, reset: () => { cancel(); set(fit); }, events: { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel: cancel } };
}

const within = <T,>(items: T[], ok: (item: T) => boolean) => {
  let low = 0, high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ok(items[middle]!)) low = middle + 1;
    else high = middle;
  }
  return Math.max(0, low - 1);
};

/** Runs this once that time has passed, also when it is put off meanwhile. */
function after(time: RefObject<number>, run: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    const rest = time.current! - performance.now();
    if (rest > 0) timer = setTimeout(check, rest);
    else run();
  };
  check();
  return () => clearTimeout(timer);
}

/** So that neither a hit nor scrolling back loads them again. */
const linesOf = (id: string, page: number) => client.fetchQuery(queries.lines(id, page)).then(({ lines }) => lines!);

/** `sonnet`: in what Sonnet read, on the pages where it did. */
function useFind(doc: Doc, ready: number, match: Match | undefined, page: RefObject<number>, moves: RefObject<number>, sonnet: boolean) {
  const [open, setOpen] = useState(false);
  const [typed, type] = useState('');
  const [found, setFound] = useState<{ query: string; counts: number[]; done: boolean; of?: unknown }>({ query: '', counts: [], done: true });
  const [hit, setHit] = useState<Spot>();
  const answer = useServer(queries.text(doc.id, ready, open));
  const pages = answer.data;
  const folded = useMemo(() => new Map<number, Folded>(), [pages, match, sonnet]);
  const query = wanted(typed);
  const asked = useRef({ query: '', moves: 0, gone: false });
  useEffect(() => {
    if (!open || asked.current.query !== query) {
      asked.current = { query: open ? query : '', moves: moves.current!, gone: false };
      setHit(undefined);
    }
    if (!open || !query) return setFound({ query: '', counts: [], done: true });
    if (!pages) return;
    let active = true;
    async function search() {
      await new Promise(resolve => setTimeout(resolve, 80));
      const counts: number[] = pages!.map(() => 0);
      const start = page.current! - 1;
      let first: Spot | undefined;
      let since = performance.now();
      for (let i = 0; i < pages!.length && active; i++) {
        const at = (start + i) % pages!.length;
        let text = folded.get(at);
        if (!text) {
          const page = pages![at];
          const lines = sonnet && page?.sonnet !== undefined ? sonnetLines(page.sonnet) : page?.lines?.map(text => ({ text })) ?? [];
          folded.set(at, text = fold(whole(redact(lines, match).map(line => line.text))));
        }
        counts[at] = find(text, query).length;
        if (!first && counts[at]) {
          first = { page: at + 1, index: 0, jump: false };
          if (!asked.current.gone) {
            setHit({ ...first, jump: moves.current === asked.current.moves });
            setFound({ query, counts: counts.slice(), done: false });
          }
          asked.current.gone = true;
        }
        if (performance.now() - since < 8) continue;
        await new Promise(resolve => setTimeout(resolve));
        since = performance.now();
      }
      if (!active) return;
      // After more was read or a rule has changed, the hit from before may not be there any more.
      setHit(hit => hit && counts[hit.page - 1]! > hit.index ? hit : first);
      setFound({ query, counts, done: true, of: folded });
    }
    void search();
    return () => { active = false; };
  }, [open, query, pages, match, sonnet]);
  /** Until all pages are counted neither the number of a hit nor the way to the next one is known. */
  const isCounted = found.query === query && found.of === folded;
  const total = isCounted ? found.counts.reduce((sum, n) => sum + n, 0) : 0;
  const number = hit && found.counts.slice(0, hit.page - 1).reduce((sum, n) => sum + n, hit.index + 1);
  function step(by: 1 | -1) {
    if (!hit || !total) return;
    const { counts } = found;
    let { page, index } = hit;
    index += by;
    while (index < 0 || index >= counts[page - 1]!) {
      page = (page - 1 + by + counts.length) % counts.length + 1;
      index = by > 0 ? 0 : counts[page - 1]! - 1;
    }
    setHit({ page, index, jump: true });
  }
  function change(text: string) {
    // At once, so that the hit of the words before does not still take the column with it.
    if (wanted(text) !== query) setHit(undefined);
    type(text);
  }
  const said = !query ? '' : answer.error && !pages ? 'No connection' : !isCounted ? '…' :
    total ? `${number} / ${total}` : '0';
  return { open, setOpen, typed, type: change, query: open ? found.query : '', hit, step, said, total };
}

/** One page of the column. It loads after the one that is read, and not in passing. */
function Leaf({ doc, page, photo, ratio, width, height, top, unread, current, near, inView, picked, later, hold, moving, places, match, query, now, measured, settled }: {
  doc: Doc; page: number; photo?: number; ratio: number; width: number; height: number; top: number; unread: boolean; current: boolean;
  near: boolean; inView: boolean; picked: boolean; later: boolean; hold: RefObject<number>; moving: RefObject<number>; places?: Place[]; match?: Match;
  query: string; now?: number; measured: (key: string, ratio: number) => void; settled: (page: number, done: boolean) => void;
}) {
  const [live, start] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [text, setText] = useState<Layout['lines']>();
  const isWanted = now !== undefined || picked;
  useLayoutEffect(() => live || !current ? undefined : after(hold, () => start(true)), [live, current]);
  useEffect(() => live || current || !inView && later ? undefined : after(inView ? hold : moving, () => start(true)), [live, current, later, inView]);
  useEffect(() => () => settled(page, false), []);
  useEffect(() => {
    if (!(drawn || isWanted) || photo || unread) return;
    let active = true;
    const show = () => void linesOf(doc.id, page).then(lines => active && setText(lines), () => {});
    // Hundreds of words take a slow phone longer than a frame, so they wait until the column stands still.
    const cancel = isWanted ? show() : after(moving, show);
    return () => {
      active = false;
      cancel?.();
    };
  }, [drawn, isWanted, !photo, unread, doc.id]);
  // Here and not when it arrives, so that a new rule holds at once.
  const shown = useMemo(() => photo || !text ? undefined : redact(text, match), [!photo, text, match]);
  const hits = useMemo(() => shown && query ? locate(shown, query) : [], [shown, query]);
  // No transition: with less motion everything else has one of an instant, which would leave the column at its height from before.
  return <div class="leaf absolute inset-x-0 mx-auto contain-strict transition-none" data-page={page} data-in-view={inView || undefined} aria-current={current ? 'page' : undefined}
    style={{ top: `${top}px`, width: `${width}px`, height: `${height}px` }}>
    {live && near ? <Sheet key={photo ?? 0} doc={doc} page={photo ?? page} first={current} original={!!photo} unread={unread} places={places} full={{
      ratio, rough: !drawn && inView, lines: found => client.setQueryData(queries.lines(doc.id, page).queryKey, found),
      done: ratio => {
        if (ratio) measured(photo ? `photo ${photo}` : String(page), ratio);
        setDrawn(!!ratio);
        settled(page, true);
      },
    }} /> : <span class={leaf} />}
    {hits.map((boxes, i) => boxes.map((style, j) => <i key={`${i}:${j}`} class={`hit absolute mix-blend-multiply ${i === now ? 'now bg-[rgb(255_130_20/0.75)]' : 'bg-label/55'}`} style={style} />))}
    {shown && <PageText lines={shown} width={width} ratio={ratio} />}
  </div>;
}

/** The same page as text. Nothing of its picture is loaded. */
function TextLeaf({ doc, page, single, width, height, top, unread, read, current, near, asked, later, hold, sonnet, choose, match, query, now, grown, settled, shown }: {
  doc: Doc; page: number; single: boolean; width: number; height: number; top: number; unread: boolean; read: boolean; current: boolean; near: boolean;
  asked: boolean; later: boolean; hold: RefObject<number>; sonnet: boolean; choose: (sonnet: boolean) => void; match?: Match; query: string; now?: number;
  grown: (page: number, height: number) => void; settled: (page: number, done: boolean) => void; shown: () => void;
}) {
  const [live, start] = useState(false);
  useLayoutEffect(() => live || later ? undefined : after(hold, () => start(true)), [live, later]);
  useEffect(() => () => settled(page, false), []);
  const { data, error } = useServer({ ...queries.lines(doc.id, page), enabled: !unread && (live && near || asked) });
  const isDone = !!data || !!error;
  useEffect(() => { if (isDone || unread) settled(page, true); }, [isDone, unread]);
  return <div class="leaf absolute inset-x-0 transition-none" data-page={page} aria-current={current ? 'page' : undefined}
    style={{ top: `${top}px`, width: `${width}px`, height: `${height}px` }}>
    <TextPage page={single ? undefined : page} layout={data} state={unread || error && !read ? 'Not read yet' : error ? 'Page unavailable' : '…'} match={match}
      sonnet={sonnet} choose={choose} query={query} now={now} height={height => grown(page, height)} shown={shown} />
  </div>;
}

export function Viewer({ doc, start, close, places, ready = doc.pages }: {
  doc: Doc; start: number; close: (page: number) => void; places?: Place[]; ready?: number;
}) {
  const { match } = useRedaction();
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [[wide, high, fullWidth], setSize] = useState<[number, number, boolean]>([0, 0, false]);
  const [measures, setMeasures] = useState<Record<string, number>>({});
  const [originals, setOriginals] = useState<Record<number, number>>({});
  const [isText, setIsText] = useState(false);
  const [sonnet, setSonnet] = useState(false);
  const [heights, setHeights] = useState<Record<number, number>>({});
  const [view, setView] = useState({ page: start, first: start, last: start, from: start, to: start });
  const [target, setTarget] = useState<Target>({ page: start });
  const [settled, setSettled] = useState<ReadonlySet<number>>(new Set());
  const page = Math.min(view.page, doc.pages);
  const current = useRef(page);
  current.current = page;
  const sizes = useServer(queries.sizes(doc.id, ready)).data;
  const texts = { predicate: ({ queryKey: [of, id, what] }: { queryKey: readonly unknown[] }) => of === 'pages' && id === doc.id && (what === 'lines' || what === 'text') };
  useEffect(() => () => client.removeQueries(texts), [doc.id]);
  // Sonnet's text comes while this is open.
  const reread = useRef(doc.reread?.state);
  useEffect(() => {
    if (reread.current !== doc.reread?.state) void client.invalidateQueries(texts);
    reread.current = doc.reread?.state;
  }, [doc.reread?.state]);
  const selected = useSelected(box);
  /** Counts what a person does to move, because then a hit that is still on its way should not. */
  const moves = useRef(0);
  const search = useFind(doc, ready, match, current, moves, isText && sonnet);
  const { zoom, native, reset, events } = useZoom(box);
  const { scale } = zoom;

  const photosOf = useMemo(() => {
    const all = new Map<number, number[]>();
    doc.photos?.forEach((n, i) => {
      const page = doc.photoPages?.[i] ?? (doc.joined ? 1 : n);
      all.set(page, [...all.get(page) ?? [], n]);
    });
    return (page: number) => all.get(page) ?? [];
  }, [doc]);
  const column = useMemo(() => {
    let top = 0;
    if (isText) {
      const usual = Object.values(heights)[0] ?? high;
      const leaves = Array.from({ length: doc.pages }, (_, i) => {
        const leaf = { page: i + 1, photo: undefined, ratio: 1, width: wide, height: heights[i + 1] ?? usual, top };
        top += leaf.height + GAP;
        return leaf;
      });
      return { leaves, width: wide, height: Math.max(0, top - GAP) };
    }
    let widest = 0;
    const usual = Object.values(measures)[0] ?? 850 / 1100;
    const leaves = Array.from({ length: doc.pages }, (_, i) => {
      const photos = photosOf(i + 1);
      const photo = photos[(originals[i + 1] ?? 0) - 1];
      const scan = measures[i + 1] ?? sizes?.[i]?.ratio ?? usual;
      const ratio = photo ? measures[`photo ${photo}`] ?? scan : scan;
      const width = photo || photos.length === 1 && !fullWidth ? Math.min(wide, high * ratio) : wide;
      widest = Math.max(widest, width);
      const leaf = { page: i + 1, photo, ratio, width, height: width / ratio, top };
      top += leaf.height + GAP;
      return leaf;
    });
    return { leaves, width: widest, height: Math.max(0, top - GAP) };
  }, [doc.pages, photosOf, originals, measures, sizes, wide, high, fullWidth, isText, isText && heights]);

  const place = useRef({ page: start, part: 0, center: .5, wide: 0 });
  const idle = useRef(0);
  /** Where a jump ended. The last pages cannot come to the top, but are the ones that were asked for. */
  const goal = useRef<{ page: number; top: number } | undefined>(undefined);
  const hold = useRef(0), moving = useRef(0);
  const last = useRef({ top: 0, time: 0 });
  function go(top: number, page?: number) {
    box.current!.scrollTop = top;
    goal.current = page ? { page, top: box.current!.scrollTop } : undefined;
    look();
  }
  function aim() {
    const page = Math.min(target.page, doc.pages);
    const leaf = column.leaves[page - 1]!;
    let top = (leaf.top + (target.part ?? 0) * leaf.height) * scale;
    if (target.hit?.length || target.down !== undefined) {
      const mark = target.hit?.[0];
      const y = top + (target.down ?? parseFloat(mark!.top) / 100 * leaf.height * scale);
      const from = y - box.current!.scrollTop;
      top = from < high * .1 || from > high * .6 ? Math.max(0, y - high * .3) : box.current!.scrollTop;
      if (mark && scale > 1) {
        const x = ((column.width - leaf.width) / 2 + parseFloat(mark.left) / 100 * leaf.width) * scale;
        const width = parseFloat(mark.width) / 100 * leaf.width * scale;
        box.current!.scrollLeft = x - Math.max(wide * .05, (wide - width) / 2);
      }
    }
    go(top, page);
  }
  function keepInView(page: number) {
    const node = box.current!;
    const width = column.leaves[page - 1]!.width;
    if (scale === 1 || width >= column.width) return;
    const overflow = node.scrollWidth - node.clientWidth;
    const margin = Math.min(overflow, (column.width - width) * scale) / 2;
    const left = Math.max(margin, Math.min(overflow - margin, node.scrollLeft));
    if (Math.abs(left - node.scrollLeft) > 1) node.scrollLeft = left;
  }
  function look() {
    clearTimeout(idle.current);
    const node = box.current!;
    const { leaves } = column;
    if (!leaves.length) return;
    const top = node.scrollTop;
    const at = (y: number) => within(leaves, leaf => leaf.top * scale <= y);
    const first = at(top + GAP * scale);
    const center = (node.scrollLeft + node.clientWidth / 2) / node.scrollWidth;
    place.current = { page: first + 1, part: (top / scale - leaves[first]!.top) / leaves[first]!.height, center, wide };
    if (goal.current && Math.abs(goal.current.top - top) > 2) goal.current = undefined;
    const most = node.scrollHeight - node.clientHeight;
    const next = {
      page: goal.current?.page ?? at(top + node.clientHeight * (most > 0 ? Math.min(1, top / most) : 0)) + 1,
      first: first + 1, last: at(top + node.clientHeight - 1) + 1,
      from: at(top - node.clientHeight * .75) + 1, to: at(top + node.clientHeight * 1.75) + 1,
    };
    if (scale > 1 && next.first === next.last && leaves[first]!.width < column.width) {
      idle.current = window.setTimeout(() => keepInView(next.first), STILL);
    }
    next.to = Math.min(doc.pages, Math.max(next.to, next.last + 1));
    setView(before => (Object.keys(next) as (keyof typeof next)[]).every(key => before[key] === next[key]) ? before : next);
  }
  useLayoutEffect(() => {
    const node = box.current!;
    const measure = () => {
      const { clientWidth, clientHeight } = node;
      const full = clientWidth === node.parentElement!.clientWidth;
      setSize(before => before[0] === clientWidth && before[1] === clientHeight && before[2] === full ? before : [clientWidth, clientHeight, full]);
    };
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(node);
    node.focus({ preventScroll: true });
    return () => {
      clearTimeout(idle.current);
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
  useLayoutEffect(() => {
    if (!wide || !doc.pages) return;
    const node = box.current!;
    if (scale > 1 && place.current.wide !== wide) node.scrollLeft = place.current.center * node.scrollWidth - wide / 2;
    if (goal.current) return aim();
    const leaf = column.leaves[Math.min(place.current.page, doc.pages) - 1]!;
    const top = (leaf.top + place.current.part * leaf.height) * scale;
    if (Math.abs(box.current!.scrollTop - top) > 1) go(top);
    else look();
  }, [column]);
  useLayoutEffect(() => {
    if (zoom === fit) return;
    box.current!.scrollLeft = zoom.left;
    go(zoom.top);
  }, [zoom]);
  useLayoutEffect(() => { if (wide && doc.pages) aim(); }, [target, !wide]);
  useLayoutEffect(() => {
    if (doc.pages) keepInView(goal.current?.page ?? page);
  }, [zoom, target, originals, wide, high]);
  useEffect(() => { if (!doc.pages) close(0); }, [!doc.pages]);
  function scrolled() {
    // A new size moves the column too, until it is laid out for that.
    if (box.current?.clientWidth !== wide || box.current.clientHeight !== high) return;
    const top = box.current.scrollTop, time = performance.now();
    const before = last.current;
    last.current = { top, time };
    moving.current = time + STILL;
    if (goal.current?.top !== top && Math.abs(top - before.top) > FAST * high * Math.max(8, time - before.time) / 1000) hold.current = time + REST;
    look();
  }

  useEffect(() => {
    // Only the text. A browser would add the pictures, and those are not covered.
    const copy = (event: ClipboardEvent) => {
      if (event.target instanceof HTMLInputElement) return;
      event.preventDefault();
      const selection = document.getSelection();
      event.clipboardData!.setData('text/plain', selectedText(selection) ?? String(selection));
    };
    document.addEventListener('copy', copy);
    return () => document.removeEventListener('copy', copy);
  }, []);

  const { hit } = search;
  const moved = () => { moves.current++; };
  const followed = useRef<Spot | undefined>(undefined);
  /** The hit in the text of a page that has yet to be there. */
  const awaited = useRef<{ page: number; moves: number } | undefined>(undefined);
  const reach = useCallback(() => {
    const { page, moves: before } = awaited.current ?? {};
    const mark = page && box.current!.querySelector(`.leaf[data-page="${page}"] .hit.now`);
    if (!mark) return;
    awaited.current = undefined;
    if (moves.current === before) setTarget({ page, down: mark.getBoundingClientRect().top - mark.closest('.leaf')!.getBoundingClientRect().top });
  }, []);
  useLayoutEffect(() => {
    // A new rule ends a jump that is under way, because it may cover what was found.
    if (!hit?.jump || followed.current === hit) return;
    followed.current = hit;
    awaited.current = undefined;
    const before = moves.current;
    if (isText) {
      awaited.current = { page: hit.page, moves: before };
      if (hit.page < view.from || hit.page > view.to) setTarget({ page: hit.page });
      return reach();
    }
    let active = true;
    setOriginals(({ [hit.page]: _, ...others }) => others);
    void linesOf(doc.id, hit.page).then(found => locate(redact(found, match), search.query)[hit.index], () => undefined)
      .then(found => active && moves.current === before && setTarget({ page: hit.page, hit: found }));
    return () => { active = false; };
  }, [hit, match]);
  useLayoutEffect(() => {
    if (search.open) field.current!.select();
    else box.current!.focus({ preventScroll: true });
  }, [search.open]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'f' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      search.setOpen(true);
      field.current?.select();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const measured = useCallback((key: string, ratio: number) => setMeasures(before =>
    Math.abs((before[key] ?? 0) / ratio - 1) < .001 ? before : { ...before, [key]: ratio }), []);
  const grown = useCallback((page: number, height: number) => setHeights(before =>
    !height || Math.abs((before[page] ?? 0) - height) < 1 ? before : { ...before, [page]: height }), []);
  const settle = useCallback((page: number, done: boolean) => setSettled(before => {
    if (before.has(page) === done) return before;
    const next = new Set(before);
    if (done) next.add(page);
    else next.delete(page);
    return next;
  }), []);

  const download = match ? 'Download original photo · Not redacted' : 'Download original photo';
  const photos = photosOf(page);
  const original = originals[page] ?? 0;
  const hasPhotos = !!doc.photos?.length;
  const multiple = photos.length > 1;
  const index = photos[original - 1] ?? photos[0];
  const switchTo = (n: number) => setOriginals({ ...originals, [page]: n });
  function show(text: boolean, n?: number) {
    if (n !== undefined) switchTo(n);
    if (text === isText) return;
    moved();
    const leaf = column.leaves[page - 1]!;
    setTarget({ page, part: Math.min(1, Math.max(0, (box.current!.scrollTop / scale - leaf.top) / leaf.height)) });
    reset();
    setIsText(text);
  }
  const tools = <>
    <div class={versions} role="group" aria-label="Page view">
      <button aria-pressed={!isText && !original} onClick={() => show(false, 0)}><Icon name="paper" />{index ? 'Scan' : 'Page'}</button>
      {index && <button aria-pressed={!isText && !!original} onClick={() => show(false, original || 1)}><Icon name="camera" />
        {multiple ? `Photos (${photos.length})` : 'Original'}
      </button>}
      <button aria-pressed={isText} onClick={() => show(true)}><Icon name="list" />Text</button>
    </div>
    {index && <>
      {(!multiple || !!original && !isText) && <a class={`button min-h-touch min-w-touch flex-none gap-1 p-0 ${match ? 'px-1' : ''}`} href={api.photo(doc.id, index)} download aria-label={download} title={download}>
        <Icon name="drop" />{match && <span class="text-xs leading-none wrap-normal @max-[40rem]:w-min">Not redacted</span>}
      </a>}
    </>}
    <button class="finder-button aria-pressed:bg-ink" aria-label="Find" aria-pressed={search.open} onClick={() => search.setOpen(!search.open)}><Icon name="find" /></button>
  </>;
  const browsing = multiple && !!original && !isText;
  const at = browsing ? original : page;
  const total = browsing ? photos.length : doc.pages;
  const turn = (n: number, sliding = false) => {
    hold.current = sliding ? performance.now() + REST : 0;
    moved();
    if (browsing) switchTo(n);
    else setTarget({ page: n });
  };
  const isNear = (n: number) => n >= view.from && n <= view.to;
  const isPicked = (n: number) => !!selected && n >= selected[0] && n <= selected[1];
  const away = (n: number) => n < page ? page - n + .5 : n - page;
  const next = column.leaves.slice(view.from - 1, view.to).map(leaf => leaf.page).filter(n => (isText || n !== page) && !settled.has(n)).sort((a, b) => away(a) - away(b))[0];
  return <Dialog title={browsing ? `${at} / ${total}` : `Page ${page} of ${doc.pages}`} short={total > 1 ? `${at}/${total}` : ''} close={() => close(page)} look={`${dialog} ${hasPhotos ? `${withPhotos} ${match && total > 1 ? linesCovered : lines}` : `max-w-none ${isText ? tall : ''}`}`} tools={tools}>
    {search.open && <div class="find mb-3 flex gap-2">
      <div class="relative min-w-0 flex-1">
        <input class="min-h-touch pr-[5.5rem]" ref={field} type="search" aria-label="Find in this paper" placeholder="Find" autocomplete="off" autocapitalize="off" spellcheck={false}
          enterkeyhint="search" value={search.typed} onInput={e => search.type(e.currentTarget.value)} onKeyDown={e => {
            if (e.isComposing || !['Enter', 'Escape'].includes(e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Enter') search.step(e.shiftKey ? -1 : 1);
            else search.setOpen(false);
          }} />
        <output class="pointer-events-none absolute inset-y-0 right-3 flex items-center text-quiet tabular-nums" aria-live="polite">{search.said}</output>
      </div>
      <button class={small} aria-label="Previous hit" disabled={!search.total} onClick={() => search.step(-1)}><Icon name="up" /></button>
      <button class={small} aria-label="Next hit" disabled={!search.total} onClick={() => search.step(1)}><Icon name="down" /></button>
    </div>}
    <div class={`preview min-h-0 shrink! rounded-sm outline-none [overflow-anchor:none] ${isText ? 'overflow-x-hidden overflow-y-auto' : 'pictures overflow-auto'} ${hasPhotos ? 'grid grow content-center-safe' : ''}`}
      ref={box} tabIndex={-1} onScroll={scrolled} onWheel={moved} onPointerDown={moved} onKeyDown={moved}
      onTouchMoveCapture={moved} {...isText || native ? {} : events} style={{ touchAction: isText || native ? undefined : 'pan-x pan-y' }}
      onDragStart={e => e.preventDefault()}>
      <div class="column relative mx-auto transition-none" style={{ width: `${column.width * scale}px`, height: `${column.height * scale}px` }}>
        {!!wide && column.leaves.filter(leaf => isNear(leaf.page) || isPicked(leaf.page)).map(leaf => isText ? <TextLeaf key={leaf.page} doc={doc} page={leaf.page}
          single={doc.pages === 1} width={leaf.width} height={leaf.height} top={leaf.top} unread={leaf.page > ready} read={!!sizes?.[leaf.page - 1]} current={leaf.page === page}
          near={isNear(leaf.page)} asked={hit?.page === leaf.page || isPicked(leaf.page)} later={leaf.page !== next && leaf.page !== page} hold={hold}
          sonnet={sonnet} choose={setSonnet} match={match} query={search.query} now={hit?.page === leaf.page ? hit.index : undefined}
          grown={grown} settled={settle} shown={reach} /> : <Leaf key={leaf.page} {...leaf} width={leaf.width * scale} height={leaf.height * scale} top={leaf.top * scale} doc={doc} current={leaf.page === page}
          unread={leaf.page > ready} near={isNear(leaf.page)} inView={leaf.page >= view.first && leaf.page <= view.last} picked={isPicked(leaf.page)}
          later={leaf.page !== next} hold={hold} moving={moving}
          places={places?.filter(p => p.page === leaf.page)} match={match} query={search.query}
          now={hit?.page === leaf.page ? hit.index : undefined} measured={measured} settled={settle} />)}
      </div>
    </div>
    {match && !isText && Object.values(originals).some(Boolean) && <span role="status" class="invisible mt-2 text-center text-sm font-semibold in-[.viewer:has([data-in-view]_[data-unredacted])]:visible">Original not redacted</span>}
    {total > 1 && <div class={`mt-4 select-none ${slider} ${search.open ? 'short:hidden' : ''} ${hasPhotos ? 'desk:[&>button]:min-h-touch' : ''}`}>
      <button disabled={at === 1} onClick={() => turn(at - 1)}>Previous</button>
      <input type="range" aria-label={browsing ? 'Go to photo' : 'Go to page'} min="1" max={total} value={at} onInput={e => turn(+e.currentTarget.value, true)} />
      <button disabled={at === total} onClick={() => turn(at + 1)}>Next</button>
    </div>}
  </Dialog>;
}
