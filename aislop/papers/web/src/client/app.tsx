import { useRedaction } from './cover.js';
import { Personal, SettingsMenu } from './settings.js';
import { render } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import '@fontsource/barlow-semi-condensed/latin-500.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import '@fontsource/barlow-semi-condensed/latin-700.css';
import '@fontsource/libre-franklin/latin-400.css';
import '@fontsource/libre-franklin/latin-600.css';
import './styles.css';
import type { Arrange, Arranged, Card, Change, Link, Paper } from '../shared/types.js';
import { api, Refused } from './api.js';
import { useAdd } from './add.js';
import { Dashboard } from './admin.js';
import { ArrangeDialog, type Action } from './arrange.js';
import { Connections } from './connections.js';
import { Unsure, type Decisions } from './decisions.js';
import { destination, unavailable, useDeskHistory, type Selection, type View } from './history.js';
import { messageOf, useDeskKeys, useMedia } from './hooks.js';
import { usePositions } from './positions.js';
import { Icon } from './icons.js';
import { useNotice } from './notice.js';
import { look as paperLook, PaperView } from './paper.js';
import { PauseThumbnails } from './pictures.js';
import { useReread } from './reread.js';
import { useReview } from './review.js';
import { descriptionDrafts, isCurrent, queries, refresh, useServer } from './server.js';
import { answer, everything, filterCount, spelled, type Ask, type Shape } from './asking.js';
import { COLUMNS, Filters, FilterSheet, Library, PANEL, Tools, useRoom } from './library.js';
import { isReceipt, timeline } from './rules.js';
import { MoreMenu } from '@aislop/frontend/more';
import { Dates, Strip } from './timeline.js';
import { Dialog, ErrorMessage, type Open, blank, dismissDialog, filterList, isEnter, path } from './ui.js';
import { candidates, Compare, DigitalActions, type Candidate } from './versions.js';
import { watchInsets } from './installed.js';
import './installed.css';
import './review.css';
import './utilities.css';

function stored<T extends string>(key: string, values: readonly T[]): T {
  try {
    const value = localStorage.getItem(key);
    return values.find(own => own === value) ?? values[0]!;
  } catch { return values[0]!; }
}
function store(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* It is remembered until the page is loaded again. */ }
}
const SHAPE = 'papers.view', FOLDED = 'papers.filters';
const rememberedShape = () => stored<Shape>(SHAPE, ['shelves', 'list']);

const sideButton = 'min-h-[2.25rem] w-full justify-start gap-3 rounded-none border-0 border-l-4 border-transparent bg-transparent py-1 pr-4 pl-3 text-lg leading-tight text-quiet hover:text-ink hover:filter-none! aria-[current]:border-label aria-[current]:bg-fill aria-[current]:text-ink [&>.icon]:size-5';
const tabs = 'tabs fixed inset-x-0 bottom-0 z-6 flex h-(--bar) justify-center border-0 border-t border-line bg-surface pr-(--inset-right) pb-(--inset-bottom) pl-(--inset-left) has-[.more-pages]:z-10 ' +
  "broad:border-transparent broad:bg-ground broad:pr-(--end) broad:pl-(--start) broad:shadow-[0_-0.3rem_var(--ground)] broad:before:absolute broad:before:-top-px broad:before:right-(--end) broad:before:left-(--start) broad:before:h-px broad:before:bg-line broad:before:content-[''] " +
  'rail:top-0 rail:right-auto rail:h-auto rail:w-(--rail) rail:flex-col rail:justify-start rail:border-t-0 rail:border-r rail:bg-ground rail:pt-(--inset-top) rail:pr-0';
/** Settings has its button in a file of its own, so the look of each button stands here. */
const sideAccount = 'mt-auto grid flex-none grid-cols-2 gap-x-4 px-4 [&_.icon]:hidden [&>:is(a,button)]:min-h-8 [&>:is(a,button)]:justify-start [&>:is(a,button)]:p-0 [&>:is(a,button)]:text-quiet';
const moreAccount = 'flex flex-col [&_.icon]:text-quiet [&>:is(a,button)]:flex [&>:is(a,button)]:min-h-touch [&>:is(a,button)]:w-full [&>:is(a,button)]:justify-start [&>:is(a,button)]:gap-3 [&>:is(a,button)]:px-4 ' +
  '[&>:is(a,button)]:font-condensed [&>:is(a,button)]:text-lg [&>:is(a,button)]:leading-tight [&>:is(a,button)]:font-semibold';

function App() {
  const { data, error, retry } = useServer(queries.catalog);
  if (data) return <Personal key={data.profile} profile={data.profile ?? 'local'}><Desk /></Personal>;
  if (error) return <ErrorMessage error={error} retry={retry} />;
  return <div role="status" class={`py-12 ${blank}`}>Loading…</div>;
}

function Desk() {
  const loaded = useServer({ ...queries.catalog, refetchOnMount: false });
  const catalog = loaded.data!;
  const { hide, match } = useRedaction();
  const wide = useMedia('(min-width: 69rem)');
  const [place, go] = useState(() => destination(catalog.papers, match, rememberedShape()));
  const { view, selected } = place;
  const ask = view === 'library' ? spelled(place.ask ?? everything(rememberedShape()), catalog.papers, match) : undefined;
  const select = (selected?: Selection) => {
    latest.current.hold(selected);
    go(({ unavailable: _, ...before }) => ({ ...before, selected }));
  };
  const [link, showLink] = useState<Link>();
  const [arrival, setArrived] = useState<Card & { alreadyHere?: boolean }>();
  const arrived = arrival && (catalog.papers.find(p => p.id === arrival.id) ?? arrival);
  const [query, setQuery] = useState(place.ask?.q ?? '');
  const [focused, focus] = useState(false);
  const [sheet, openSheet] = useState(false);
  const [folded, fold] = useState(() => stored(FOLDED, ['open', 'folded']) === 'folded');
  const [ack, setAck] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [saves, setSaves] = useState(0);
  const [last, setLast] = useState<{ undo: string; message: string; view: View; before?: Selection | null; reviewed?: string }>();
  const [action, arrange] = useState<Action>();
  const [connecting, setConnecting] = useState(false);
  const [batch, setBatch] = useState<{ ids: string[]; scan: boolean }>();
  const [comparisons, setComparisons] = useState<Candidate[]>([]);
  const [error, setError] = useState<string>();
  const head = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLElement>(null);
  const [editing, setEditing] = useState(new Map<string, string>());
  const time = useMemo(() => timeline(catalog, editing), [catalog, editing]);
  function keepPlace(id: string, day: string) {
    setEditing(before => new Map(before).set(id, day));
    return () => setEditing(before => {
      const next = new Map(before);
      next.delete(id);
      return next;
    });
  }
  const reviewing = view === 'unsure' && !selected;
  const review = useReview(catalog, reviewing, isCurrent(queries.catalog), saves);
  const { question } = review;
  const detail = useServer(queries.paper(selected?.id || question?.id));
  const doc = detail.data;
  const opening = !doc && !detail.error;
  const settled = ask?.q ?? '';
  const results = useServer(queries.search(settled));
  const searching = !!settled;
  const screen = ask ? JSON.stringify(ask) : view;
  const widthProbe = useRef<HTMLDivElement>(null);
  const room = useRoom(widthProbe, !!selected);
  const roomy = room >= 48;
  const inSheet = sheet && !wide && !roomy;
  const filters = ask ? filterCount(ask) : 0;
  const found = useMemo(() => ask && (!ask.q || results.data) ? answer(catalog.papers, ask, results.data, match) : undefined, [catalog, screen, results.data, match]);
  const isOver = !wide && (!!selected || view === 'unsure');
  const news = catalog.unseen && ack !== catalog.through;
  const busy = saving || !isCurrent(queries.catalog) || !!doc && !isCurrent(queries.paper(doc.id));
  const correction = useRef<Decisions['done']>(undefined);
  const done = useRef<Decisions['done']>(undefined);
  if (!busy) done.current = correction.current;
  const stale = loaded.error ?? (doc && detail.error);

  useEffect(() => {
    if (!batch?.ids.length) return;
    const timers = [2000, 6000, 20_000, 75_000].map(delay => setTimeout(() => {
      if (document.visibilityState !== 'visible' || document.querySelector('.writing, .choices, .fix, dialog[open]')) return;
      if (!search.current?.value) refresh();
    }, delay));
    return () => timers.forEach(clearTimeout);
  }, [batch]);

  // Before the next frame, or Back could still be followed by a search for what stood there before.
  useLayoutEffect(() => {
    const timer = setTimeout(() => latest.current.look(query), 400);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (view !== 'unsure' || !news) return;
    void api.seen(catalog.through).then(() => setAck(catalog.through), err => setError(messageOf(err)));
  }, [view, news, catalog.through]);

  useLayoutEffect(() => {
    const node = head.current!;
    if (wide) {
      document.documentElement.style.removeProperty('--head');
      return;
    }
    const measure = () => document.documentElement.style.setProperty('--head', `${node.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [wide, view]);

  const { seen, goal, travel, remember, hold, leave } = usePositions({ head, list, wide, room, catalog, screen, view, selected });
  const { refines, back } = useDeskHistory({
    place, ask, papers: catalog.papers, match, inSheet, close: () => select(undefined),
    onStep() {
      remember();
      arrange(undefined);
      openSheet(false);
      const next = destination(catalog.papers, match, rememberedShape());
      hold(next.selected);
      go(next);
      setQuery(next.ask?.q ?? '');
    },
  });
  useDeskKeys(search, isOver, back);

  const gone = !!selected && !!detail.error && (detail.gone || !catalog.papers.some(p => p.id === selected.id));
  useEffect(() => {
    if (!gone) return;
    arrange(undefined);
    go(unavailable);
  }, [gone]);

  function visit(next: View) {
    leave(view === next && !selected && !searching && !filters);
    openSheet(false);
    go({ view: next, ask: next === 'library' ? everything(ask?.view ?? rememberedShape()) : undefined });
    setQuery('');
  }
  function change(next: Partial<Ask>) {
    remember();
    if (next.q !== undefined) setQuery(next.q);
    go({ view: 'library', from: place.from, ask: { ...ask ?? everything(rememberedShape()), ...next } });
  }
  function choose(shape: Shape) {
    store(SHAPE, shape);
    change({ view: shape });
  }
  /** Each step of typing takes the place of the one before, so that Back leaves the search. */
  function look(text: string) {
    const q = text.trim();
    if (q === settled || view === 'unsure') return;
    remember();
    if (!q && place.from && !filters) return go({ view: place.from });
    refines.current = !!settled;
    go({ view: 'library', from: view === 'time' ? 'time' : place.from, ask: { ...ask ?? everything(rememberedShape()), q } });
  }
  function saved() {
    refresh(true);
    setSaves(n => n + 1);
  }
  function arranged(change: Arrange, result: Arranged) {
    const message = { split: `Split into ${result.papers.length} papers`, join: 'Papers joined', delete: 'Paper deleted', restore: 'Paper restored' };
    setLast({ view, undo: result.undo, message: message[change.action], before: selected ?? null });
    setBatch({ ids: result.papers.map(p => p.id), scan: false });
    arrange(undefined);
    setError(undefined);
    const first = result.papers[0];
    refines.current = !!selected && !!first;
    if (first) open(first);
    else select(undefined);
    saved();
  }
  function unarranged(err: unknown) {
    if (!(err instanceof Refused)) setLast(undefined);
    setError(messageOf(err));
    refresh();
  }
  function type(text: string) {
    setQuery(text);
    if (view === 'unsure') go({ view: 'time' });
    else if (selected) select(undefined);
    if (!text.trim()) latest.current.look('');
  }
  const open: Open = (doc, passage) => {
    showLink(undefined);
    setArrived(undefined);
    select({ id: doc.id, passage: passage && { ...passage, text: '' }, digital: doc.digital });
  };
  async function save(doc: Paper, change: Change, message: string) {
    if (busy) return;
    setSaving(true);
    setError(undefined);
    const draft = descriptionDrafts.get(doc.id);
    try {
      setLast({ ...await api.change(doc.id, change), message, view, reviewed: question?.id });
      if (change.action === 'describe' && descriptionDrafts.get(doc.id) === draft) descriptionDrafts.delete(doc.id);
      if (change.action === 'correct') correction.current = { id: doc.id, field: change.key };
      saved();
    } catch (err) {
      if (!(err instanceof Refused)) setLast(undefined);
      setError(messageOf(err));
      refresh();
    } finally {
      setSaving(false);
    }
  }
  async function undo() {
    if (!last || busy) return;
    setSaving(true);
    setError(undefined);
    try {
      await api.undo(last.undo);
      if (last.before !== undefined) {
        setBatch(undefined);
        if (view === 'unsure') visit('time');
        select(last.before ?? undefined);
      }
      setLast(undefined);
      saved();
      if (last.reviewed) review.pick(last.reviewed);
    } catch (err) {
      if (err instanceof Refused) setLast(undefined);
      setError(messageOf(err));
      refresh();
    } finally {
      setSaving(false);
    }
  }
  /** For what is called long after the render it was made in: by an upload that gets further, and by the kept lists. */
  const latest = useRef<{ save: typeof save; look: typeof look; change: typeof change; hold: typeof hold; show: (doc: Card) => void; idle: () => boolean }>(null!);
  latest.current = {
    save, look, change, hold,
    show: doc => visit(doc.date ? 'time' : 'library'),
    idle: () => view !== 'unsure' && !selected && !query && !document.querySelector('.fix, dialog[open]'),
  };
  const add = useAdd({ wide, profile: catalog.profile ?? 'local', fail: setError, done: (papers, digitalFor) => {
    const repeated = papers.find(p => p.alreadyHere);
    const next = candidates(papers, digitalFor);
    if (next.length) setComparisons(waiting => [...waiting, ...next]);
    if (digitalFor) {
      if (repeated) setArrived(repeated);
      return;
    }
    const first = papers[0]!;
    setBatch({ ids: [...new Set(papers.map(p => p.id))], scan: true });
    if (!next.length && latest.current.idle()) {
      latest.current.show(first);
      open(first);
      if (repeated) setArrived(repeated);
    } else setArrived(repeated ?? first);
  } });
  const { jobs, sending } = add;
  const comparing = comparisons[0];
  function changedVersions(paper: Paper) {
    setLast(undefined);
    setBatch(undefined);
    open(paper);
    saved();
  }

  function nav(name: View, text: string) {
    const unsure = name === 'unsure';
    return <button class={wide ? sideButton : ''} aria-current={name === view ? 'page' : undefined}
      aria-label={unsure ? `${text}, ${review.count}${news ? ', new' : ''}` : undefined}
      onClick={() => visit(name)}>{!unsure || wide ? <Icon name={name} /> : null}{text}
      {unsure && <b class={`review-count min-w-6 rounded-[1rem] px-1 font-condensed text-base leading-[1.4] font-bold tabular-nums ${wide ? 'ml-auto' : '-order-1'} ${news ? 'new bg-label text-on-label' : wide ? 'bg-ground text-ink' : 'bg-fill text-ink'}`}>{review.count}</b>}</button>;
  }
  const signOut = <button class={`plain ${wide ? '' : 'mt-2 min-h-[3.25rem]! rounded-none border-t border-line pt-2'}`} disabled={!!sending} onClick={() => {
    setError(undefined);
    void api.signOut(catalog.profile ?? 'local').catch(err => setError(messageOf(err)));
  }}><Icon name="leave" />Sign out</button>;
  const account = <div class={`account ${wide ? sideAccount : moreAccount}`}>
    <SettingsMenu />
    <button class="plain" onClick={() => setConnecting(true)}><Icon name="connections" />Connections</button>
    {catalog.admin && <a class="button plain" href={location.protocol === 'file:' ? '?admin' : '/admin'}><Icon name="admin" />Admin</a>}
    {!wide && <button class="plain" onClick={() => arrange('deleted')}><Icon name="restore" />Deleted</button>}
    {signOut}
  </div>;
  const menu = <nav class={wide ? '' : tabs} aria-label="Main">
    {nav('time', 'Timeline')}{nav('library', 'Library')}
    {!wide && add.button(<><Icon name="add" />Add</>)}
    {nav('unsure', 'Unsure')}
    {!wide && <MoreMenu icon={<Icon name="more" />}>{account}</MoreMenu>}
  </nav>;
  const matches = useMemo(() => found && (searching || filters) ? new Set(found.shown.map(doc => doc.id)) : undefined, [found]);
  const strip = <Strip time={time} today={catalog.today} wide={wide} seen={seen}
    matches={matches}
    travel={key => { travel(key); visit('time'); }} />;
  const decisions = useMemo<Decisions>(() => ({
    busy, done: done.current, save: (...decision) => void latest.current.save(...decision),
  }), [busy, done.current]);
  const current = selected?.id;
  // With thousands of papers, drawing a list again for each letter that is typed takes seconds.
  const panel = !folded && !wide && roomy;
  const lists = useMemo(() => {
    const props = { decisions, open, current };
    return {
      dates: <Dates {...props} time={time} today={catalog.today} wide={wide} at={goal} keepPlace={keepPlace} />,
      library: ask && found && <Library {...props} catalog={catalog} ask={ask} results={results.data} found={found} wide={wide} room={room}
        panel={panel} change={next => latest.current.change(next)} showLink={showLink} deleted={() => arrange('deleted')} />,
      filters: wide && !folded && ask && found && <Filters papers={catalog.papers} ask={ask} change={next => latest.current.change(next)} counts={found.counts}
        deleted={searching || filters || ask.view === 'list' ? () => arrange('deleted') : undefined} />,
    };
  }, [decisions, current, time, catalog, wide, goal, found, room, roomy, folded]);
  // The page stays as it was until the answer to what was typed comes.
  const drawn = useRef(lists);
  if (lists.library || !ask) drawn.current = lists;
  const retry = () => refresh();
  const lost = results.data ? undefined : results.error;
  const tools = ask && <Tools ask={ask} change={change} choose={choose} filters={filters} opened={wide || roomy ? !folded : undefined}
    sortable={ask.view === 'list' && room - (panel ? PANEL : 0) < COLUMNS} open={() => {
      if (!wide && !roomy) return openSheet(true);
      store(FOLDED, folded ? 'open' : 'folded');
      fold(!folded);
    }}>{searching && !results.data && !results.error && <small role="status">Searching…</small>}</Tools>;
  const title = <span class={`wordmark ${wide ? 'px-4' : 'pointer-events-none relative top-[max(0.75rem,var(--inset-top))] z-5 mb-2 flex min-h-[2.2rem] items-center pl-(--start) fold:max-desk:short:hidden'}`}>papers</span>;
  const { reread, outcome, reparse, notice } = useReread(doc, busy);
  const lastBox = useNotice(last, () => setLast(undefined), busy);
  const arrivedBox = useNotice(arrival, () => setArrived(undefined), !!comparing);
  const corner = <div class="corner" aria-live="polite">
    {!reviewing && notice}
    {add.preparing && <div class="uploading grid! p-3!"><span>Preparing…<progress /></span></div>}
    {sending ? <div class="uploading grid! p-3!"><span>{sending.total > 1 ? `Uploading ${sending.current} of ${sending.total}` : 'Uploading…'}
      <progress value={sending.total > 1 ? sending.current - 1 : undefined} max={sending.total} />
    </span></div> : jobs.length > 0 && <div class="uploading grid! p-3!">
      {jobs.some(job => !job.papers.length) && <span>Reading…<progress /></span>}
      {jobs.flatMap(job => job.papers.map(p => <span key={`${job.job}:${p.id}`}>
        {hide(p.title)} · {p.ready} of {p.pages}<progress value={p.ready} max={p.pages} />
      </span>))}
    </div>}
    {arrived && <div class={`arrived ${selected?.id === arrived.id ? 'flex-nowrap!' : ''}`} {...arrivedBox}>
      <span class="line-clamp-2 text-balance leading-tight">{arrival?.alreadyHere && <strong class="block">Already here</strong>}
        {(!arrival?.alreadyHere || selected?.id !== arrived.id) && hide(arrived.title)}</span>
      <div class="ml-auto flex max-w-full flex-wrap justify-end gap-2">
        {selected?.id !== arrived.id && <button onClick={() => open(arrived)}>Open</button>}
        <button aria-label="Dismiss" onClick={() => setArrived(undefined)}><Icon name="close" /></button>
      </div>
    </div>}
    {error ? <div role="alert">{hide(error)}<button onClick={() => setError(undefined)}>Close</button></div> :
      place.unavailable ? <div role="alert">Paper unavailable<button onClick={() => visit('time')}>Timeline</button></div> :
      stale && <div role="alert">{hide(stale)}<button onClick={retry}>Try again</button></div>}
    {last && view !== 'unsure' && <div class="undo" {...lastBox}><span>{hide(last.message)}</span><button disabled={busy} onClick={undo}>Undo</button>
      <button aria-label="Dismiss" onClick={() => setLast(undefined)}><Icon name="close" /></button></div>}
  </div>;
  const reviewCorner = reviewing && !wide && corner;
  return <div class={`desk${selected ? ' split' : ''}${match ? ' redacting' : ''}`}>
    {wide && <aside class="side col-start-1 row-span-full flex min-h-0 flex-col gap-3 overflow-y-auto border-r border-line bg-surface pt-3 pb-2">{title}{menu}
      {ask && !folded && !lost && <section class={`filter-panel min-h-[9rem] flex-[1_1_0] border-y border-line px-4 pb-3 [&_.filter-find]:bg-surface [&_.filter-find]:pt-3 ${filterList}`} aria-label="Filters">{drawn.current.filters}</section>}{account}</aside>}
    {!wide && title}
    <header ref={head} class="head sticky top-0 z-4 bg-ground pt-[max(0.75rem,var(--inset-top))] pr-(--end) pb-1 pl-(--start) desk:static desk:col-[2/-1] desk:row-start-1 desk:flex desk:items-center desk:justify-between desk:gap-3 desk:border-b desk:border-line desk:px-4 desk:py-[0.6rem]" inert={isOver}>
      <div class="relative flex items-center desk:max-w-[46rem] desk:flex-1 [&>.icon]:pointer-events-none [&>.icon]:absolute [&>.icon]:left-4 [&>.icon]:text-quiet desk:[&>.icon]:left-3 desk:[&>.icon]:w-5" role="search"><Icon name="find" />
        <input class="min-h-[3.25rem] border-2 border-ink px-12 text-lg text-ellipsis desk:min-h-10 desk:pl-10 desk:text-base" type="search" ref={search} placeholder="Who, what or when" aria-label="Find a paper" value={focused ? query : hide(query, true)}
          onFocus={() => focus(true)} onBlur={() => focus(false)}
          onInput={e => type(e.currentTarget.value)} onKeyDown={e => {
            if (isEnter(e)) look(query);
            if (e.key === 'Escape' && !e.isComposing) { type(''); search.current?.blur(); }
          }} />
        {query ? <button class="absolute right-1 min-h-touch min-w-touch bg-transparent p-0 text-quiet desk:min-h-8 desk:min-w-8" aria-label="Clear" onClick={() => type('')}><Icon name="close" /></button> : wide && <kbd class="pointer-events-none absolute right-3">/</kbd>}
      </div>
      {wide ? add.button(<><Icon name="add" />Add</>, 'primary') : view === 'library' ? tools : strip}
    </header>
    <main class="time pr-(--end) pb-[calc(var(--bar)+var(--foot)+1.5rem)] pl-(--start) desk:col-start-2 desk:row-start-2 desk:overflow-y-auto desk:px-5 desk:pb-12" ref={list} inert={isOver || view === 'unsure'}>
      <div ref={widthProbe} aria-hidden="true" class="h-0 w-full" />
      {ask && <>
        {wide && tools}
        {lost ? <ErrorMessage error={lost} retry={retry} /> :
          <PauseThumbnails.Provider value={isOver || !!selected && opening}>
            {drawn.current.library || <div class={`py-12 ${blank}`} role="status">Searching…</div>}
          </PauseThumbnails.Provider>}
      </>}
      <div hidden={view === 'library'}>
        <PauseThumbnails.Provider value={isOver || view !== 'time' || !!selected && opening}>{lists.dates}</PauseThumbnails.Provider>
      </div>
    </main>
    {reviewing && <PauseThumbnails.Provider value={!!question && opening}>{review.panel}</PauseThumbnails.Provider>}
    {reviewing && !question && <main class={`check check-done ${blank}`}>{review.menu}<Icon name="check" /><h1>That’s all</h1>
      {notice}
      {reviewCorner}
      {last?.view === 'unsure' && <button disabled={busy} onClick={undo}>Undo</button>}
      <button class="primary" onClick={() => visit('time')}>Timeline</button></main>}
    {(selected || question) && !doc && <main class={selected ? paperLook : `check ${blank}`}>
      {question && review.menu}
      {reviewCorner}
      {selected && <button onClick={back}>Back</button>}
      {detail.error ? <ErrorMessage error={detail.error} retry={retry} /> : <span role="status">Loading…</span>}
    </main>}
    {doc && question && <Unsure key={`${doc.id}:${question.key}`} doc={doc} field={question.key} reread={reread} notice={notice} corner={reviewCorner}
      menu={review.menu} next={review.next} more={review.count > 1} wide={wide} decisions={decisions} undo={last?.view === 'unsure' ? undo : undefined} />}
    {doc && selected && <PaperView key={`${doc.id}:${doc.digital ?? ''}`} doc={doc} papers={catalog.papers} decisions={decisions} reread={outcome} inventory={!!catalog.inventory}
      digitalActions={(isReceipt(doc) || doc.digital || doc.kind === 'Unreadable') &&
        <DigitalActions doc={doc} busy={busy || !!sending || add.preparing} take={add.take} removed={() => changedVersions(doc)} />}
      passage={selected.digital === doc.digital ? selected.passage : undefined} wide={wide} close={back} open={open} showLink={showLink}
      arrange={arrange} batch={batch?.ids.includes(doc.id) ? batch : undefined} />}
    {wide && <footer class="years-bar z-4 col-[2/-1] row-start-3 h-(--strip) border-t border-line bg-surface px-5 pt-2">{strip}</footer>}
    {inSheet && ask && found && <FilterSheet catalog={catalog} ask={ask} change={change} found={found} close={() => openSheet(false)}
      deleted={searching || filters || ask.view === 'list' ? () => { openSheet(false); arrange('deleted'); } : undefined} />}
    {action && <ArrangeDialog doc={doc} reparse={reparse} start={action} catalog={catalog} error={error} done={arranged} failed={unarranged} close={() => {
      arrange(undefined);
      setError(undefined);
    }} />}
    {!wide && menu}
    {link && <Dialog title={hide(link.name, true)} close={() => showLink(undefined)}>
      <p class={path}>{hide([...link.path, link.model, link.tag].filter(Boolean).join(' › '))}</p>
      <ul class="rows mt-4">{catalog.papers.filter(p => p.thing?.tag === link.tag || p.original?.tag === link.tag).map(p =>
        <li key={p.id}><button class="row" onClick={() => open(p)}><Icon name="paper" /><span>{hide(p.title)}</span></button></li>)}</ul>
    </Dialog>}
    {connecting && <Connections close={() => setConnecting(false)} />}
    {add.dialogs}
    {comparing && <Compare key={comparing.digital} candidate={comparing} done={paper => {
      setComparisons(waiting => waiting.slice(1));
      if (paper) changedVersions(paper);
    }} />}
    {!reviewCorner && corner}
  </div>;
}

export function mount() {
  watchInsets();
  const admin = location.protocol === 'file:' ? location.search === '?admin' : location.pathname === '/admin';
  if (admin) window.addEventListener('popstate', dismissDialog);
  render(admin ? <Dashboard /> : <App />, document.getElementById('app')!);
}
