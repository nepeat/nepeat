import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import type { Paper, Place } from '../shared/types.js';
import { api } from './api.js';
import { useRedaction, type Match } from './cover.js';
import type { Layout } from './covered-page.js';
import { useLoad } from './hooks.js';
import { Icon } from './icons.js';
import { find, fold, locate, PageText, redact, useSelected, wanted, whole, type Folded, type Hit } from './page-text.js';
import { Sheet } from './pages.js';
import { Dialog } from './ui.js';
import './viewer.css';

type Doc = Pick<Paper, 'id' | 'pages' | 'photos' | 'joined' | 'photoPages'>;
type Lines = Layout['lines'];
/** `jump`: the column goes there. Not when somebody moved on before it was found. */
type Spot = { page: number; index: number; jump: boolean };

const GAP = 12;
/** Pages that pass by faster than this many screens a second are not loaded, nor until this long after. */
const FAST = 4, REST = 120;
/** Text comes when the column stood still for this long, which is longer than between two swipes. */
const STILL = 300;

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

/** The lines of the last pages that were asked for, so that neither a hit nor scrolling back loads them again. */
function keepLines(id: string) {
  const kept = new Map<number, Promise<Lines>>();
  function put(page: number, lines: Promise<Lines>) {
    kept.delete(page);
    kept.set(page, lines);
    lines.catch(() => { if (kept.get(page) === lines) kept.delete(page); });
    if (kept.size > 40) kept.delete(kept.keys().next().value!);
    return lines;
  }
  return { put, get: (page: number) => put(page, kept.get(page) ?? api.lines(id, page)) };
}

function useFind(doc: Doc, ready: number, match: Match | undefined, page: RefObject<number>, moves: RefObject<number>) {
  const [open, setOpen] = useState(false);
  const [typed, type] = useState('');
  const [found, setFound] = useState<{ query: string; counts: number[]; done: boolean; of?: unknown }>({ query: '', counts: [], done: true });
  const [hit, setHit] = useState<Spot>();
  const answer = useLoad(open ? doc.id : undefined, ready, api.text);
  const pages = answer?.data;
  const folded = useMemo(() => new Map<number, Folded>(), [pages, match]);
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
          const lines = pages![at]?.lines?.map(text => ({ text })) ?? [];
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
  }, [open, query, pages, match]);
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
  const said = !query ? '' : answer?.error && !pages ? 'No connection' : !isCounted ? '…' :
    total ? `${number} / ${total}` : '0';
  return { open, setOpen, typed, type: change, query: open ? found.query : '', hit, step, said, total };
}

/** One page of the column. It loads after the one that is read, and not in passing. */
function Leaf({ doc, page, photo, ratio, width, height, top, unread, current, near, inView, picked, later, hold, moving, places, match, lines, query, now, measured, settled }: {
  doc: Doc; page: number; photo?: number; ratio: number; width: number; height: number; top: number; unread: boolean; current: boolean;
  near: boolean; inView: boolean; picked: boolean; later: boolean; hold: RefObject<number>; moving: RefObject<number>; places?: Place[]; match?: Match; lines: ReturnType<typeof keepLines>;
  query: string; now?: number; measured: (key: string, ratio: number) => void; settled: (page: number, done: boolean) => void;
}) {
  const [live, start] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [text, setText] = useState<Lines>();
  const isWanted = now !== undefined || picked;
  useLayoutEffect(() => live || later ? undefined : after(hold, () => start(true)), [live, later]);
  useEffect(() => () => settled(page, false), []);
  useEffect(() => {
    if (!(drawn || isWanted) || photo || unread) return;
    let active = true;
    const show = () => void lines.get(page).then(lines => active && setText(lines), () => {});
    // Hundreds of words take a slow phone longer than a frame, so they wait until the column stands still.
    const cancel = isWanted ? show() : after(moving, show);
    return () => {
      active = false;
      cancel?.();
    };
  }, [drawn, isWanted, !photo, unread, lines]);
  // Here and not when it arrives, so that a new rule holds at once.
  const shown = useMemo(() => photo || !text ? undefined : redact(text, match), [!photo, text, match]);
  const hits = useMemo(() => shown && query ? locate(shown, query) : [], [shown, query]);
  return <div class="leaf" data-page={page} aria-current={current ? 'page' : undefined}
    style={{ top: `${top}px`, width: `${width}px`, height: `${height}px` }}>
    {live && near ? <Sheet key={photo ?? 0} doc={doc} page={photo ?? page} original={!!photo} unread={unread} places={places} full={{
      ratio, rough: !drawn && inView, lines: found => void lines.put(page, Promise.resolve(found)),
      done: ratio => {
        if (ratio) measured(photo ? `photo ${photo}` : String(page), ratio);
        setDrawn(!!ratio);
        settled(page, true);
      },
    }} /> : <span class="sheet full" />}
    {hits.map((boxes, i) => boxes.map((style, j) => <i key={`${i}:${j}`} class={`hit${i === now ? ' now' : ''}`} style={style} />))}
    {shown && <PageText lines={shown} width={width} ratio={ratio} />}
  </div>;
}

export function Viewer({ doc, start, close, places, ready = doc.pages }: {
  doc: Doc; start: number; close: () => void; places?: Place[]; ready?: number;
}) {
  const { match } = useRedaction();
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [[wide, high], setSize] = useState<[number, number]>([0, 0]);
  const [measures, setMeasures] = useState<Record<string, number>>({});
  const [originals, setOriginals] = useState<Record<number, number>>({});
  const [view, setView] = useState({ page: start, first: start, last: start, from: start, to: start });
  const [target, setTarget] = useState<{ page: number; hit?: Hit }>({ page: start });
  const [settled, setSettled] = useState<ReadonlySet<number>>(new Set());
  const page = Math.min(view.page, doc.pages);
  const current = useRef(page);
  current.current = page;
  const sizes = useLoad(doc.id, ready, api.sizes)?.data;
  const lines = useMemo(() => keepLines(doc.id), [doc.id]);
  const selected = useSelected(box);
  /** Counts what a person does to move, because then a hit that is still on its way should not. */
  const moves = useRef(0);
  const search = useFind(doc, ready, match, current, moves);

  const photosOf = useMemo(() => {
    const all = new Map<number, number[]>();
    doc.photos?.forEach((n, i) => {
      const page = doc.photoPages?.[i] ?? (doc.joined ? 1 : n);
      all.set(page, [...all.get(page) ?? [], n]);
    });
    return (page: number) => all.get(page) ?? [];
  }, [doc]);
  const column = useMemo(() => {
    const usual = Object.values(measures)[0] ?? 850 / 1100;
    let top = 0;
    const leaves = Array.from({ length: doc.pages }, (_, i) => {
      const photos = photosOf(i + 1);
      const photo = photos[(originals[i + 1] ?? 0) - 1];
      const scan = measures[i + 1] ?? sizes?.[i]?.ratio ?? usual;
      const ratio = photo ? measures[`photo ${photo}`] ?? scan : scan;
      const width = photos.length && (photos.length === 1 || photo) ? Math.min(wide, high * ratio) : wide;
      const leaf = { page: i + 1, photo, ratio, width, height: width / ratio, top };
      top += leaf.height + GAP;
      return leaf;
    });
    return { leaves, height: Math.max(0, top - GAP) };
  }, [doc.pages, photosOf, originals, measures, sizes, wide, high]);

  const place = useRef({ page: start, part: 0 });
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
    let { top } = leaf;
    if (target.hit?.length) {
      const y = top + parseFloat(target.hit[0]!.top) / 100 * leaf.height;
      const from = y - box.current!.scrollTop;
      top = from < high * .1 || from > high * .6 ? Math.max(0, y - high * .3) : box.current!.scrollTop;
    }
    go(top, page);
  }
  function look() {
    const node = box.current!;
    const { leaves } = column;
    if (!leaves.length) return;
    const top = node.scrollTop;
    const at = (y: number) => within(leaves, leaf => leaf.top <= y);
    const first = at(top + GAP);
    place.current = { page: first + 1, part: (top - leaves[first]!.top) / leaves[first]!.height };
    if (goal.current && Math.abs(goal.current.top - top) > 2) goal.current = undefined;
    const most = node.scrollHeight - node.clientHeight;
    const next = {
      page: goal.current?.page ?? at(top + node.clientHeight * (most > 0 ? Math.min(1, top / most) : 0)) + 1,
      first: first + 1, last: at(top + node.clientHeight - 1) + 1,
      from: at(top - node.clientHeight * .75) + 1, to: at(top + node.clientHeight * 1.75) + 1,
    };
    next.to = Math.min(doc.pages, Math.max(next.to, next.last + 1));
    setView(before => (Object.keys(next) as (keyof typeof next)[]).every(key => before[key] === next[key]) ? before : next);
  }
  useLayoutEffect(() => {
    const node = box.current!;
    const measure = () => setSize(before => before[0] === node.clientWidth && before[1] === node.clientHeight ? before : [node.clientWidth, node.clientHeight]);
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(node);
    node.focus({ preventScroll: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
  useLayoutEffect(() => {
    if (!wide || !doc.pages) return;
    if (goal.current) return aim();
    const leaf = column.leaves[Math.min(place.current.page, doc.pages) - 1]!;
    const top = leaf.top + place.current.part * leaf.height;
    if (Math.abs(box.current!.scrollTop - top) > 1) go(top);
    else look();
  }, [column]);
  useLayoutEffect(() => { if (wide && doc.pages) aim(); }, [target, !wide]);
  useEffect(() => { if (!doc.pages) close(); }, [!doc.pages]);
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
      event.clipboardData!.setData('text/plain', String(document.getSelection()));
    };
    document.addEventListener('copy', copy);
    return () => document.removeEventListener('copy', copy);
  }, []);

  const { hit } = search;
  const moved = () => { moves.current++; };
  const followed = useRef<Spot | undefined>(undefined);
  useLayoutEffect(() => {
    // A new rule ends a jump that is under way, because it may cover what was found.
    if (!hit?.jump || followed.current === hit) return;
    followed.current = hit;
    let active = true;
    const before = moves.current;
    setOriginals(({ [hit.page]: _, ...others }) => others);
    void lines.get(hit.page).then(found => locate(redact(found, match), search.query)[hit.index], () => undefined)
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
  const multiple = photos.length > 1;
  const index = photos[original - 1] ?? photos[0];
  const switchTo = (n: number) => setOriginals({ ...originals, [page]: n });
  const tools = <>
    {index && <>
      <div class="versions" role="group" aria-label="Page view">
        <button aria-pressed={!original} onClick={() => switchTo(0)}><Icon name="paper" />Scan</button>
        <button aria-pressed={!!original} onClick={() => switchTo(original || 1)}><Icon name="camera" />
          {multiple ? `Photos (${photos.length})` : 'Original'}
        </button>
      </div>
      {(!multiple || !!original) && <a class="button" href={api.photo(doc.id, index)} download aria-label={download} title={download}>
        <Icon name="drop" /><span>{match ? 'Not redacted' : 'Download original photo'}</span>
      </a>}
    </>}
    <button class="finder-button" aria-label="Find" aria-pressed={search.open} onClick={() => search.setOpen(!search.open)}><Icon name="find" /></button>
  </>;
  const browsing = multiple && !!original;
  const at = browsing ? original : page;
  const total = browsing ? photos.length : doc.pages;
  const turn = (n: number) => {
    moved();
    if (browsing) switchTo(n);
    else setTarget({ page: n });
  };
  const isNear = (n: number) => n >= view.from && n <= view.to;
  const isPicked = (n: number) => !!selected && n >= selected[0] && n <= selected[1];
  // One after the other from the one that is read, first downwards, so that it does not share the connection.
  const away = (n: number) => n < page ? page - n + .5 : n - page;
  const next = column.leaves.slice(view.from - 1, view.to).map(leaf => leaf.page).filter(n => !settled.has(n)).sort((a, b) => away(a) - away(b))[0];
  return <Dialog title={browsing ? `${at} / ${total}` : `Page ${page} of ${doc.pages}`} short={`${at} / ${total}`} close={close} look={doc.photos?.length ? 'viewer photo' : 'viewer'} tools={tools}>
    {search.open && <div class="find">
      <div>
        <input ref={field} type="search" aria-label="Find in this paper" placeholder="Find" autocomplete="off" autocapitalize="off" spellcheck={false}
          enterkeyhint="search" value={search.typed} onInput={e => search.type(e.currentTarget.value)} onKeyDown={e => {
            if (e.isComposing || !['Enter', 'Escape'].includes(e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Enter') search.step(e.shiftKey ? -1 : 1);
            else search.setOpen(false);
          }} />
        <output aria-live="polite">{search.said}</output>
      </div>
      <button aria-label="Previous hit" disabled={!search.total} onClick={() => search.step(-1)}><Icon name="up" /></button>
      <button aria-label="Next hit" disabled={!search.total} onClick={() => search.step(1)}><Icon name="down" /></button>
    </div>}
    <div class="preview" ref={box} tabIndex={-1} onScroll={scrolled} onWheel={moved} onTouchMove={moved} onPointerDown={moved} onKeyDown={moved}
      onDragStart={e => e.preventDefault()}>
      <div class="column" style={{ height: `${column.height}px` }}>
        {!!wide && column.leaves.filter(leaf => isNear(leaf.page) || isPicked(leaf.page)).map(leaf => <Leaf key={leaf.page} {...leaf} doc={doc} current={leaf.page === page}
          unread={leaf.page > ready} near={isNear(leaf.page)} inView={leaf.page >= view.first && leaf.page <= view.last} picked={isPicked(leaf.page)}
          later={leaf.page !== next && leaf.page !== page} hold={hold} moving={moving}
          places={places?.filter(p => p.page === leaf.page)} match={match} lines={lines} query={search.query}
          now={hit?.page === leaf.page ? hit.index : undefined} measured={measured} settled={settle} />)}
      </div>
    </div>
    {total > 1 && <div class="turn">
      <button disabled={at === 1} onClick={() => turn(at - 1)}>Previous</button>
      <input type="range" aria-label={browsing ? 'Go to photo' : 'Go to page'} min="1" max={total} value={at} onInput={e => {
        hold.current = performance.now() + REST;
        turn(+e.currentTarget.value);
      }} />
      <button disabled={at === total} onClick={() => turn(at + 1)}>Next</button>
    </div>}
  </Dialog>;
}
