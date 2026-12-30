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
import type { Arrange, Arranged, Card, Catalog, Change, Hit, Link, Paper, Upload } from '../shared/types.js';
import { api, Gone, Refused, uploadIsTooLarge } from './api.js';
import { Dashboard } from './admin.js';
import { ArrangeDialog, type Action } from './arrange.js';
import { Connections } from './connections.js';
import { Unsure, type Decisions } from './decisions.js';
import { messageOf, poll, useLoad, useMedia } from './hooks.js';
import { Icon } from './icons.js';
import { useNotice } from './notice.js';
import { PaperView } from './paper.js';
import { useReread } from './reread.js';
import { useReview } from './review.js';
import { searchState, timeline } from './rules.js';
import { Scan } from './scan.js';
import { isLarge, photoParts, uploadParts } from './uploads.js';
import { MoreMenu } from '@aislop/frontend/more';
import { Dates, Found, Library, Strip } from './timeline.js';
import { Dialog, ErrorMessage, isEnter, type Open } from './ui.js';
import './arrange.css';
import { phoneScroller, watchInsets } from './installed.js';
import './installed.css';
import './review.css';

type View = 'time' | 'library' | 'unsure';
/** Where the browser's Back returns to. It stays when the page is loaded again. */
type Spot = { view: View; selected?: Selection; unavailable?: boolean };
const spot = () => (history.state as { papers?: Spot } | null)?.papers;
const unavailable: Spot = { view: 'time', unavailable: true };

function address({ view, selected }: Spot) {
  if (location.protocol === 'file:') return;
  if (!selected) return view === 'time' ? '/' : `/${view}`;
  const page = selected.passage?.page;
  return `/papers/${encodeURIComponent(selected.id)}${page ? `?page=${page}` : ''}`;
}

function destination(papers: Card[]): Spot {
  const saved = spot();
  if (saved && (location.protocol === 'file:' || address(saved) === location.pathname + location.search)) {
    const id = saved.selected?.id;
    return id && !papers.some(p => p.id === id) ? unavailable : saved;
  }
  const path = location.pathname;
  if (path === '/library' || path === '/unsure') return { view: path === '/library' ? 'library' : 'unsure' };
  if (!path.startsWith('/papers/') || location.protocol === 'file:') return { view: 'time' };
  let id: string;
  try { id = decodeURIComponent(path.slice('/papers/'.length)); }
  catch { return unavailable; }
  const doc = papers.find(p => p.id === id);
  if (!doc) return unavailable;
  const page = Number(new URLSearchParams(location.search).get('page'));
  const passage = Number.isInteger(page) && page > 0 && page <= doc.pages ? { page, text: '', places: [] } : undefined;
  return { view: 'time', selected: { id: doc.id, passage } };
}

type Selection = { id: string; passage?: Hit['passages'][number] };

function App() {
  const [version, setVersion] = useState(0);
  const latest = useRef(0);
  const refresh = () => {
    setVersion(++latest.current);
    return latest.current;
  };
  const catalog = useLoad('catalog', version, api.catalog);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const returned = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') timer = setTimeout(refresh, 100);
    };
    document.addEventListener('visibilitychange', returned);
    window.addEventListener('focus', returned);
    window.addEventListener('online', returned);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', returned);
      window.removeEventListener('focus', returned);
      window.removeEventListener('online', returned);
    };
  }, []);
  if (catalog?.data) return <Personal key={catalog.data.profile} profile={catalog.data.profile ?? 'local'}>
    <Desk catalog={catalog.data} version={catalog.version} refresh={refresh} failed={catalog.error} />
  </Personal>;
  if (catalog?.error) return <ErrorMessage error={catalog.error} retry={refresh} />;
  return <div role="status" class="nothing">Loading…</div>;
}

/** `refresh` returns the version that shows everything saved so far. */
function Desk({ catalog, version, refresh, failed }: {
  catalog: Catalog; version: number; refresh: () => number; failed?: string;
}) {
  const { hide, match } = useRedaction();
  const wide = useMedia('(min-width: 69rem)');
  const [place, go] = useState(() => destination(catalog.papers));
  const { view, selected } = place;
  const select = (selected?: Selection) => go(before => ({ view: before.view, selected }));
  const [link, showLink] = useState<Link>();
  const [scan, setScan] = useState<File[]>();
  const [scanError, setScanError] = useState<string>();
  const [scanStarts, setScanStarts] = useState<number[]>([]);
  const [longPage, setLongPage] = useState(false);
  const [drag, setDrag] = useState(false);
  const [jobs, setJobs] = useState<Upload[]>([]);
  const [arrival, setArrived] = useState<Card>();
  const arrived = arrival && (catalog.papers.find(p => p.id === arrival.id) ?? arrival);
  const [sending, setSending] = useState<{ current: number; total: number }>();
  const scanBatch = useRef<{ accepted: Promise<Card[]>[]; begun?: { files: File[]; long: boolean; sent: number; job?: string } }>({ accepted: [] });
  const [query, setQuery] = useState('');
  const [focused, focus] = useState(false);
  const [settled, settle] = useState('');
  const [seen, setSeen] = useState(catalog.today.slice(0, 7));
  const [goal, setGoal] = useState<string>();
  const [ack, setAck] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [needed, setNeeded] = useState(0);
  const [last, setLast] = useState<{ undo: string; message: string; view: View; before?: Selection | null; reviewed?: string }>();
  const [action, arrange] = useState<Action>();
  const [connecting, setConnecting] = useState(false);
  const [batch, setBatch] = useState<{ ids: string[]; scan: boolean }>();
  const [error, setError] = useState<string>();
  const head = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLElement>(null);
  const positions = useRef({ time: 0, library: 0, unsure: 0 });
  const target = useRef<string | undefined>(undefined);
  const time = useMemo(() => timeline(catalog), [catalog]);
  const reviewing = view === 'unsure' && !selected;
  const review = useReview(catalog, reviewing, version, needed);
  const { question } = review;
  const detail = useLoad(selected?.id || question?.id, version, api.detail);
  const results = useLoad(settled || undefined, version, api.search);
  const state = searchState(query, settled, results?.data);
  const searching = !!settled;
  const covered = !wide && (!!selected || view === 'unsure');
  const news = catalog.unseen && ack !== catalog.through;
  const busy = saving || version < needed || (!!detail?.data && detail.version < needed);
  const done = useRef(0);
  if (!busy) done.current = needed;
  const stale = failed ?? (detail?.data && detail.error);

  useEffect(() => {
    if (!batch?.ids.length) return;
    const timers = [2000, 6000, 20_000, 75_000].map(delay => setTimeout(() => {
      if (document.visibilityState !== 'visible' || document.querySelector('.writing, .choices, .fix, dialog[open]')) return;
      if (!search.current?.value) refresh();
    }, delay));
    return () => timers.forEach(clearTimeout);
  }, [batch]);

  useEffect(() => {
    const timer = setTimeout(() => settle(query.trim()), 400);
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

  const scroller = () => wide ? list.current! : phoneScroller();
  useLayoutEffect(() => {
    if (view !== 'unsure') scroller().scrollTop = searching ? 0 : positions.current[view];
  }, [view, settled, wide]);

  useLayoutEffect(() => {
    const key = target.current;
    if (!key || searching || view !== 'time') return;
    target.current = undefined;
    const dest = [...list.current!.querySelectorAll<HTMLElement>('[data-month]')].find(el => el.dataset.month! <= key);
    if (key > catalog.today.slice(0, 7)) scroller().scrollTop = 0;
    else (dest ?? [...list.current!.querySelectorAll('[data-month]')].at(-1))?.scrollIntoView({ block: 'start' });
  });

  useLayoutEffect(() => {
    if (!selected) return;
    const entries = [...list.current!.querySelectorAll<HTMLElement>(`[data-id="${CSS.escape(selected.id)}"]`)];
    entries.find(entry => entry.offsetParent)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected, wide, catalog]);

  useLayoutEffect(() => {
    const here = spot();
    if (!here || place.unavailable) history.replaceState({ papers: { view, selected } }, '', address(place));
    else if (here.view !== view || here.selected?.id !== selected?.id || here.selected?.passage?.page !== selected?.passage?.page) {
      history.pushState({ papers: place }, '', address(place));
    }
  }, [place]);
  useEffect(() => {
    history.scrollRestoration = 'manual';
    function step() {
      latest.current.remember();
      arrange(undefined);
      go(destination(latest.current.papers));
    }
    window.addEventListener('popstate', step);
    return () => window.removeEventListener('popstate', step);
  }, []);

  const gone = !!selected && !!detail?.error && (detail.gone || !catalog.papers.some(p => p.id === selected.id));
  useEffect(() => {
    if (!gone) return;
    arrange(undefined);
    go(unavailable);
  }, [gone]);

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
      if (view !== 'time' || searching) return;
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
  }, [wide, view, searching, catalog]);

  useEffect(() => {
    function press(e: KeyboardEvent) {
      if (document.querySelector('dialog[open]') || e.target instanceof HTMLInputElement) return;
      if (e.key === 'Escape') select(undefined);
      if (e.key === '/' && !covered) { e.preventDefault(); search.current?.focus(); }
    }
    function over(e: DragEvent) {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      if (!sending) setDrag(true);
    }
    function leave(e: DragEvent) { if (!e.relatedTarget) setDrag(false); }
    function drop(e: DragEvent) {
      e.preventDefault();
      setDrag(false);
      if (e.dataTransfer?.files.length && !sending) setScan(before => [...before ?? [], ...e.dataTransfer!.files]);
    }
    window.addEventListener('keydown', press);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('keydown', press);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [covered, sending]);

  function remember() {
    if (!searching && view !== 'unsure') positions.current[view] = scroller().scrollTop;
  }
  function visit(next: View) {
    remember();
    if (view === next && !selected && !searching && !target.current) scroller().scrollTop = 0;
    go({ view: next });
    setQuery('');
    settle('');
  }
  function arranged(change: Arrange, result: Arranged) {
    const message = { split: `Split into ${result.papers.length} papers`, join: 'Papers joined', delete: 'Paper deleted', restore: 'Paper restored' };
    setLast({ view, undo: result.undo, message: message[change.action], before: selected ?? null });
    setBatch({ ids: result.papers.map(p => p.id), scan: false });
    arrange(undefined);
    setError(undefined);
    const first = result.papers[0];
    if (first) open(first);
    else select(undefined);
    setNeeded(refresh());
  }
  function unarranged(err: unknown) {
    if (!(err instanceof Refused)) setLast(undefined);
    setError(messageOf(err));
    refresh();
  }
  function type(text: string) {
    if (!searching && !query) remember();
    go({ view: view === 'unsure' ? 'time' : view });
    setQuery(text);
    if (!text.trim()) settle('');
  }
  const open: Open = (doc, passage) => {
    showLink(undefined);
    setArrived(undefined);
    select({ id: doc.id, passage: passage && { ...passage, text: '' } });
  };
  async function save(doc: Paper, change: Change, message: string) {
    if (busy) return;
    setSaving(true);
    setError(undefined);
    try {
      setLast({ ...await api.change(doc.id, change), message, view, reviewed: question?.id });
      setNeeded(refresh());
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
      const at = refresh();
      if (last.reviewed) review.pick(last.reviewed, at);
      setNeeded(at);
    } catch (err) {
      if (err instanceof Refused) setLast(undefined);
      setError(messageOf(err));
      refresh();
    } finally {
      setSaving(false);
    }
  }
  /** For what is called long after the render it was made in: by an upload that gets further, and by the kept lists. */
  const latest = useRef<{ papers: Card[]; save: typeof save; type: typeof type; remember: typeof remember; show: (doc: Card) => void; idle: () => boolean }>(null!);
  latest.current = {
    papers: catalog.papers, save, type, remember,
    show: doc => visit(doc.date ? 'time' : 'library'),
    idle: () => view !== 'unsure' && !selected && !query && !document.querySelector('.fix, dialog[open]'),
  };
  async function follow(job: Upload) {
    const id = job.job;
    try {
      let started = false;
      while (job.state === 'waiting' || job.state === 'reading') {
        const now = job;
        setJobs(list => list.some(one => one.job === id) ? list.map(one => one.job === id ? now : one) : [...list, now]);
        if (!started && job.papers[0]) {
          started = true;
          refresh();
        }
        job = await poll(() => api.progress(id));
      }
      if (job.state === 'failed') setError(job.error ?? 'Upload failed');
      else if (job.joined === false) setError('Could not join the photos. They were saved as separate pages.');
      return job.papers;
    } catch (err) {
      // Its papers were deleted while they were read.
      if (!(err instanceof Gone)) setError(messageOf(err));
      return [];
    } finally {
      refresh();
      setJobs(list => list.filter(one => one.job !== id));
    }
  }
  async function finishScan() {
    const { accepted } = scanBatch.current;
    scanBatch.current = { accepted: [] };
    const papers = (await Promise.all(accepted)).flat();
    const first = papers[0];
    if (!first) return;
    setBatch({ ids: [...new Set(papers.map(p => p.id))], scan: true });
    if (latest.current.idle()) {
      latest.current.show(first);
      open(first);
    } else setArrived(first);
  }
  async function take(files: File[], starts: number[], long = false) {
    setScan(undefined);
    setScanError(undefined);
    setError(undefined);
    const papers = (long ? [{ files, starts: [] }] : uploadParts(files, starts))
      .map(paper => ({ ...paper, parts: long || isLarge(paper.files) ? photoParts(paper.files) : undefined }));
    const total = papers.reduce((sum, { parts }) => sum + (parts?.length ?? 1), 0);
    const scan = scanBatch.current;
    let current = 0;
    let sent = 0;
    try {
      for (const paper of papers) {
        let job!: Upload;
        if (paper.parts) {
          if (uploadIsTooLarge(paper.files)) throw new Error('This paper is over 95 MB. Remove photos or start a new letter.');
          const before = scan.begun;
          const goesOn = before?.long === long && before.files.length === paper.files.length && before.files.every((f, n) => f === paper.files[n]);
          const begun: NonNullable<typeof before> = scan.begun = goesOn ? before : { files: paper.files, long, sent: 0 };
          let first = 1;
          for (const [i, photos] of paper.parts.entries()) {
            current++;
            if (i >= begun.sent) {
              setSending({ current, total });
              job = await api.uploadPhotos(photos, { long, first, more: i + 1 < paper.parts.length, job: begun.job });
              begun.job = job.job;
              begun.sent = i + 1;
            }
            first += photos.length;
          }
          scan.begun = undefined;
        } else {
          setSending({ current: ++current, total });
          job = await api.upload(paper.files, paper.starts);
        }
        sent += paper.files.length;
        scan.accepted.push(follow(job));
      }
      setScanStarts([]);
      setLongPage(false);
    } catch (err) {
      if (err instanceof Gone) scan.begun = undefined;
      setScanStarts(starts.filter(n => n > sent + 1).map(n => n - sent));
      setScan(files.slice(sent));
      const message = messageOf(err);
      setScanError(message === 'No connection' ? 'No connection — tap Add to retry.' : message);
      refresh();
      return;
    } finally {
      setSending(undefined);
    }
    await finishScan();
  }

  function nav(name: View, text: string) {
    const unsure = name === 'unsure';
    return <button aria-current={name === view ? 'page' : undefined}
      aria-label={unsure ? `${text}, ${review.count}${news ? ', new' : ''}` : undefined}
      onClick={() => visit(name)}>{!unsure || wide ? <Icon name={name} /> : null}{text}
      {unsure && <b class={`review-count${news ? ' new' : ''}`}>{review.count}</b>}</button>;
  }
  const signOut = <button class="plain sign-out" onClick={() => {
    setError(undefined);
    void api.signOut().catch(err => setError(messageOf(err)));
  }}><Icon name="leave" />Sign out</button>;
  const account = <div class="account">
    <SettingsMenu />
    <button class="plain" onClick={() => setConnecting(true)}><Icon name="connections" />Connections</button>
    {catalog.admin && <a class="button plain" href={location.protocol === 'file:' ? '?admin' : '/admin'}><Icon name="admin" />Admin</a>}
    {signOut}
  </div>;
  const menu = <nav class={wide ? '' : 'tabs'} aria-label="Main">
    {nav('time', 'Timeline')}{nav('library', 'Library')}
    {!wide && <button onClick={() => setScan([])} disabled={!!sending}><Icon name="camera" />Scan</button>}
    {nav('unsure', 'Unsure')}
    {!wide && <MoreMenu icon={<Icon name="more" />} mark={match && 'redaction on'}>{account}</MoreMenu>}
  </nav>;
  const strip = <Strip time={time} today={catalog.today} upright={wide} seen={seen}
    matches={searching ? new Set(results?.data?.found.map(hit => hit.id)) : undefined}
    travel={key => { target.current = key; setGoal(key); visit('time'); setSeen(key); }} />;
  const decisions = useMemo<Decisions>(() => ({
    busy, done: done.current, save: (...decision) => void latest.current.save(...decision),
  }), [busy, done.current]);
  const current = selected?.id;
  // With thousands of papers, drawing a list again for each letter that is typed takes seconds.
  const lists = useMemo(() => {
    const props = { decisions, open, version, current };
    return {
      dates: <Dates {...props} time={time} today={catalog.today} wide={wide} at={goal} />,
      library: <Library {...props} catalog={catalog} showLink={showLink} />,
      found: results?.data && <Found {...props} results={results.data} catalog={catalog} clear={() => latest.current.type('')} />,
    };
  }, [decisions, version, current, time, catalog, wide, goal, results?.data]);
  const retry = () => refresh();
  const title = <span class="wordmark">papers</span>;
  const back = () => select(undefined);
  const doc = detail?.data;
  const { reread, notice } = useReread(doc, busy, refresh);
  const lastBox = useNotice(last, () => setLast(undefined), busy);
  const arrivedBox = useNotice(arrival, () => setArrived(undefined));
  return <div class={`desk${selected ? ' split' : ''}${match ? ' redacting' : ''}`}>
    {wide && <aside class="side">{title}{menu}{strip}{account}</aside>}
    <header ref={head} class="head" inert={covered}>
      {!wide && title}
      <div class="search" role="search"><Icon name="find" />
        <input type="search" ref={search} placeholder="Who, what or when" aria-label="Find a paper" value={focused ? query : hide(query, true)}
          onFocus={() => focus(true)} onBlur={() => focus(false)}
          onInput={e => type(e.currentTarget.value)} onKeyDown={e => {
            if (isEnter(e)) settle(query.trim());
            if (e.key === 'Escape' && !e.isComposing) { type(''); search.current?.blur(); }
          }} />
        {query ? <button class="clear" aria-label="Clear" onClick={() => type('')}><Icon name="close" /></button> : wide && <kbd>/</kbd>}
      </div>
      {wide ? <button class="primary" disabled={!!sending} onClick={() => setScan([])}><Icon name="add" />Add</button> : view !== 'library' && strip}
    </header>
    <main class="time" ref={list} inert={covered || view === 'unsure'}>
      {searching ? results?.error && !results.data && settled === query.trim() ? <ErrorMessage error={results.error} retry={retry} /> :
        !results?.data || (state === 'typing' && !results.data.found.length) ? <div class="nothing" role="status">Searching…</div> :
          lists.found : view === 'library' && <>
            {lists.library}
            <button class="plain trash-link" onClick={() => arrange('deleted')}><Icon name="restore" />Deleted</button>
          </>}
      <div hidden={searching || view === 'library'}>{lists.dates}</div>
    </main>
    {reviewing && review.panel}
    {reviewing && !question && <main class="check check-done nothing">{review.menu}<Icon name="check" /><h1>That’s all</h1>
      {notice}
      {last?.view === 'unsure' && <button disabled={busy} onClick={undo}>Undo</button>}
      <button class="primary" onClick={() => visit('time')}>Timeline</button></main>}
    {(selected || question) && !doc && <main class={selected ? 'paper' : 'check nothing'}>
      {question && review.menu}
      {selected && <button onClick={back}>Back</button>}
      {detail?.error ? <ErrorMessage error={detail.error} retry={retry} /> : <span role="status">Loading…</span>}
    </main>}
    {doc && question && <Unsure key={`${doc.id}:${question.key}`} doc={doc} field={question.key} reread={reread} notice={notice}
      menu={review.menu} next={review.next} more={review.count > 1} wide={wide} decisions={decisions} undo={last?.view === 'unsure' ? undo : undefined} />}
    {doc && selected && <PaperView key={doc.id} doc={doc} papers={catalog.papers} decisions={decisions} reread={reread}
      passage={selected.passage} wide={wide} close={back} open={open} showLink={showLink}
      arrange={arrange} batch={batch?.ids.includes(doc.id) ? batch : undefined} />}
    {action && <ArrangeDialog doc={doc} start={action} papers={catalog.papers} error={error} done={arranged} failed={unarranged} close={() => {
      arrange(undefined);
      setError(undefined);
    }} />}
    {!wide && menu}
    {link && <Dialog title={hide(link.name, true)} close={() => showLink(undefined)}>
      <p class="path">{hide([...link.path, link.model, link.tag].filter(Boolean).join(' › '))}</p>
      <ul class="rows">{catalog.papers.filter(p => p.thing?.tag === link.tag || p.original?.tag === link.tag).map(p =>
        <li key={p.id}><button class="row" onClick={() => open(p)}><Icon name="paper" /><span>{hide(p.title)}</span></button></li>)}</ul>
    </Dialog>}
    {connecting && <Connections close={() => setConnecting(false)} />}
    {scan && <Scan initialStarts={scanStarts} long={longPage} setLong={setLongPage} files={scan} wide={wide} error={scanError} upload={take} set={files => {
      setScan(files);
      setScanError(undefined);
    }} close={() => {
      setScan(undefined);
      setScanStarts([]);
      setLongPage(false);
      setScanError(undefined);
      void finishScan();
    }} />}
    {drag && <div class="drop"><span><Icon name="drop" />Add</span></div>}
    <div class="corner" aria-live="polite">
      {!reviewing && notice}
      {sending ? <div class="uploading"><span>{sending.total > 1 ? `Uploading ${sending.current} of ${sending.total}` : 'Uploading…'}
        <progress value={sending.total > 1 ? sending.current - 1 : undefined} max={sending.total} />
      </span></div> : jobs.length > 0 && <div class="uploading">
        {jobs.some(job => !job.papers.length) && <span>Reading…<progress /></span>}
        {jobs.flatMap(job => job.papers.map(p => <span key={`${job.job}:${p.id}`}>
          {hide(p.title)} · {p.ready} of {p.pages}<progress value={p.ready} max={p.pages} />
        </span>))}
      </div>}
      {arrived && <div {...arrivedBox}><span>{hide(arrived.title)}</span><button onClick={() => open(arrived)}>Open</button>
        <button aria-label="Dismiss" onClick={() => setArrived(undefined)}><Icon name="close" /></button></div>}
      {error ? <div role="alert">{hide(error)}<button onClick={() => setError(undefined)}>Close</button></div> :
        place.unavailable ? <div role="alert">Paper unavailable<button onClick={() => visit('time')}>Timeline</button></div> :
        stale && <div role="alert">{hide(stale)}<button onClick={retry}>Try again</button></div>}
      {last && view !== 'unsure' && <div class="undo" {...lastBox}><span>{hide(last.message)}</span><button disabled={busy} onClick={undo}>Undo</button>
        <button aria-label="Dismiss" onClick={() => setLast(undefined)}><Icon name="close" /></button></div>}
    </div>
  </div>;
}

export function mount() {
  watchInsets();
  const admin = location.protocol === 'file:' ? location.search === '?admin' : location.pathname === '/admin';
  render(admin ? <Dashboard /> : <App />, document.getElementById('app')!);
}
