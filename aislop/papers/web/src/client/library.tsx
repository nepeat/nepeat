import { Chips, Choices, FindChoice, Segments, type Chip } from '@aislop/frontend/filters';
import { paths } from '@aislop/frontend/icons';
import '@aislop/frontend/filters.css';
import type { ComponentChildren, RefObject } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Card, Catalog, Hit, Link, Results } from '../shared/types.js';
import { columns, coverResults, defaultSort, everything, facets, filterCount, finder, nextSort, NO_DATE, sift, type Answer, type Ask, type Column, type Facet, type Shape, type Sort } from './asking.js';
import { useRedaction } from './cover.js';
import { Icon, PATHS } from './icons.js';
import { Sheet } from './pages.js';
import { dated, long, money, pageCount, shelves } from './rules.js';
import { Entry, Passage, type ListProps } from './timeline.js';
import { Dialog, type Open, type ShowLink } from './ui.js';
import './library.css';

const count = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'paper' : 'papers'}`;
const capital = (word: string) => word[0]!.toUpperCase() + word.slice(1);

/** In rem: the panel with its gap, and the list that has a column for each value. */
export const PANEL = 17;
export const COLUMNS = 52;

export type Change = (change: Partial<Ask>) => void;

/** In rem, so that it goes with the size of the letters. */
export function useRoom(ref: RefObject<HTMLElement | null>, isSplit: boolean) {
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current!;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const measure = () => {
      const { paddingLeft, paddingRight } = getComputedStyle(node);
      setRoom(Math.floor((node.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)) / rem));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [isSplit]);
  return room;
}

const sorts: [Sort | '', string][] = [
  ['-date', 'Newest'], ['date', 'Oldest'], ['title', 'Title A–Z'], ['-title', 'Title Z–A'], ['sender', 'Sender A–Z'],
  ['-sender', 'Sender Z–A'], ['kind', 'Kind A–Z'], ['-kind', 'Kind Z–A'], ['-amount', 'Highest'], ['amount', 'Lowest'],
];

export function Tools({ ask, change, choose, filters, open, opened, sortable, children }: {
  ask: Ask; change: Change; choose: (view: Shape) => void; filters: number; open: () => void; opened?: boolean;
  sortable: boolean; children?: ComponentChildren;
}) {
  return <div class="tools">
    <button class="filters-button" aria-expanded={opened} aria-label={filters ? `Filters, ${filters} set` : 'Filters'} onClick={open}>
      <Icon name="filter" />Filters{filters > 0 && <b>{filters}</b>}
    </button>
    {children}
    {sortable && <select aria-label="Sort" value={defaultSort(ask) ?? ''}
      onChange={e => change({ sort: (e.currentTarget.value || undefined) as Sort | undefined })}>
      {ask.q && <option value="">Best</option>}
      {sorts.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </select>}
    <Segments label="View" value={ask.view} choose={choose} options={[
      { value: 'shelves', name: 'Shelves', path: PATHS.library }, { value: 'list', name: 'List', path: paths.list },
    ]} />
  </div>;
}

/** Shows what redaction covers only while somebody is changing it. */
function Bound({ label, type, value = '', shown = value, set }: {
  label: string; type: 'date' | 'amount'; value?: string; shown?: string; set: (value: string) => void;
}) {
  const { match, hide } = useRedaction();
  const [open, show] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const covered = !open && !!value && !!match && match(value).length + match(shown).length > 0;
  useLayoutEffect(() => { if (open && document.activeElement !== input.current) input.current?.focus(); }, [open]);
  return <label class={type === 'date' && !covered ? 'day-field' : undefined}>{label}{covered ? <button type="button" onClick={() => show(true)}>{hide(value === shown ? value : shown, true)}</button> :
    <input ref={input} {...type === 'date' ? { type } : { type: 'text', inputMode: 'decimal' as const, placeholder: '$' }} value={value}
      onFocus={() => show(true)} onBlur={() => show(false)} onChange={e => set(e.currentTarget.value.trim())} />}
    {type === 'date' && !covered && <Icon name="calendar" />}</label>;
}

function amountOf(text: string) {
  const number = Number(text.replace(/[$,\s]/g, ''));
  return text && Number.isFinite(number) ? number : undefined;
}

function useNames(papers: Card[]) {
  return useMemo(() => {
    const things = new Map<string, string>();
    for (const { thing, original } of papers) {
      for (const link of [thing, original]) if (link) things.set(link.tag, [link.name, link.model].filter(Boolean).join(' '));
    }
    return (facet: Facet, value: string) => facet === 'thing' ? things.get(value) ?? value : value === NO_DATE && facet === 'year' ? 'No date' : value;
  }, [papers]);
}

export function Filters({ papers, ask, change, counts, deleted }: {
  papers: Card[]; ask: Ask; change: Change; counts: Answer['counts']; deleted?: () => void;
}) {
  const { match, hide } = useRedaction();
  const [typed, type] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const forget = () => { if (match?.(typed).length) type(''); };
  useEffect(forget, [match]);
  const fits = useMemo(() => finder(typed), [typed]);
  const nameOf = useNames(papers);
  const all = useMemo(() => {
    const { counts } = sift(papers, everything('list'), match);
    const order = (facet: Facet) => [...counts[facet]].sort(([a, n], [b, m]) =>
      facet === 'year' ? Number(a === NO_DATE) - Number(b === NO_DATE) || b.localeCompare(a) : m - n || nameOf(facet, a).localeCompare(nameOf(facet, b)));
    return Object.fromEntries(facets.map(facet => [facet, order(facet).map(([value]) => value)])) as Record<Facet, string[]>;
  }, [papers, nameOf, match]);
  const safeName = useMemo(() => {
    const kept = new Map<string, string>();
    return (name: string) => {
      if (!kept.has(name)) kept.set(name, hide(name, true));
      return kept.get(name)!;
    };
  }, [match]);
  const groups = facets.map(facet => {
    const choices = [...ask[facet].filter(value => !all[facet].includes(value)), ...all[facet]].map(value => {
      const name = nameOf(facet, value);
      return { value, name: safeName(name), given: name, count: counts[facet].get(value) ?? 0, checked: ask[facet].includes(value) };
    }).filter(choice => choice.count || choice.checked);
    // Only what can be read is searched, so typing a covered name does not find it.
    const found = fits && new Set(choices.filter(choice => fits(choice.name)).map(choice => choice.value));
    return { facet, found, choices: choices.filter(choice => !found || choice.checked || found.has(choice.value)) };
  });
  const look = 'Needs a look';
  const canLook = (counts.look > 0 || !!ask.look) && (!fits || !!ask.look || fits(look));
  const isNone = fits && !fits(look) && groups.every(({ found }) => !found!.size);
  return <div class="filters" ref={box}>
    <FindChoice value={typed} blur={forget} type={text => {
      type(text);
      box.current!.parentElement!.scrollTop = 0;
    }} />
    {isNone && <p class="filter-none" role="status">No match</p>}
    {canLook && <Choices toggle={() => change({ look: ask.look ? undefined : true })}
      choices={[{ value: 'look', name: look, count: counts.look, checked: !!ask.look }]} />}
    {groups.map(({ facet, found, choices }) => <Choices key={facet} title={capital(facet)} found={found}
      toggle={value => change({ [facet]: ask[facet].includes(value) ? ask[facet].filter(own => own !== value) : [...ask[facet], value] })}
      toggleAll={(values, on) => change({ [facet]: [...ask[facet].filter(own => !values.includes(own)), ...on ? values : []] })}
      choices={choices.map(({ given, ...choice }) => ({ ...choice, shown: hide(given) }))} />)}
    {(!fits || ask.from || ask.to) && <fieldset class="filter-group bounds days"><legend>Date</legend>
      <Bound label="From" type="date" value={ask.from} shown={ask.from && long(ask.from)} set={from => change({ from: from || undefined })} />
      <Bound label="To" type="date" value={ask.to} shown={ask.to && long(ask.to)} set={to => change({ to: to || undefined })} />
    </fieldset>}
    {(!fits || ask.min !== undefined || ask.max !== undefined) && <fieldset class="filter-group bounds"><legend>Amount</legend>
      <Bound label="From" type="amount" value={ask.min?.toString()} set={text => change({ min: amountOf(text) })} />
      <Bound label="To" type="amount" value={ask.max?.toString()} set={text => change({ max: amountOf(text) })} />
    </fieldset>}
    {deleted && !fits && <button class="plain trash-link" onClick={deleted}><Icon name="restore" />Deleted</button>}
  </div>;
}

const usd = (amount: number) => amount.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: amount % 1 ? 2 : 0 });
function span(from: string | undefined, to: string | undefined) {
  if (from && to) return `${from} – ${to}`;
  return from ? `From ${from}` : `To ${to}`;
}

function useChips(papers: Card[], ask: Ask, change: Change): Chip[] {
  const { hide } = useRedaction();
  const nameOf = useNames(papers);
  const chip = (key: string, name: string, without: Partial<Ask>): Chip =>
    ({ key, name: hide(name, true), shown: hide(name), remove: () => change(without) });
  return [
    ...ask.look ? [chip('look', 'Needs a look', { look: undefined })] : [],
    ...facets.flatMap(facet => ask[facet].map(value =>
      chip(`${facet}:${value}`, nameOf(facet, value), { [facet]: ask[facet].filter(own => own !== value) }))),
    ...ask.from || ask.to ? [chip('date', span(ask.from && long(ask.from), ask.to && long(ask.to)), { from: undefined, to: undefined })] : [],
    ...ask.min !== undefined || ask.max !== undefined ? [chip('amount', span(ask.min === undefined ? undefined : usd(ask.min),
      ask.max === undefined ? undefined : usd(ask.max)), { min: undefined, max: undefined })] : [],
  ];
}

const nothing: Partial<Ask> = { kind: [], sender: [], thing: [], year: [], from: undefined, to: undefined, min: undefined, max: undefined, look: undefined };

const CHUNK = 60;

/** Draws its children while they are near. Otherwise there is an empty place as high as they were in this `layout`, or of this height. `keep`: from then on they stay. */
function Near({ start, stay, keep, height, layout = '', wide, children }: {
  start: boolean; stay: boolean; keep?: boolean; height: string; layout?: string; wide: boolean; children: () => ComponentChildren;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(start);
  const heights = useRef(new Map<string, string>());
  useEffect(() => {
    if (keep && near) return;
    const node = ref.current!;
    const observer = new IntersectionObserver(entries => {
      const isNear = entries.at(-1)!.isIntersecting;
      if (!isNear && node.firstChild) heights.current.set(layout, `${node.offsetHeight}px`);
      setNear(isNear);
    }, {
      root: wide ? node.closest('.time') : null, rootMargin: '100% 0px',
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [wide, layout, keep && near]);
  const drawn = near || stay;
  return <div ref={ref} class="near" style={drawn ? undefined : { height: heights.current.get(layout) ?? height }}>{drawn && children()}</div>;
}

function Row({ doc, hit, words, open, current }: { doc: Card; hit?: Hit; words: string[]; open: Open; current: boolean }) {
  const { hide } = useRedaction();
  const first = hit?.passages[0];
  const off = (key: string) => hit?.off === key ? ' off' : '';
  const amount = doc.amount ?? doc.gross;
  return <li class={`slip${current ? ' current' : ''}${hit ? ' found-in' : ''}`} data-id={doc.id}>
    <button class="over" aria-label={hide(doc.title, true) + (first ? `, page ${first.page}` : '')} aria-current={current ? 'true' : undefined} onClick={() => open(doc, first)} />
    <Sheet doc={doc} cover={first ? undefined : doc} page={first?.page} places={first?.places} unread={doc.ready < (first?.page ?? 1)} />
    <span class="name"><span>{hide(doc.title)}</span>{doc.unsure.length > 0 && <i class="mark-unsure" title="Needs a look">?</i>}</span>
    <span class="by"><span class="sender">{hide(doc.sender ?? doc.maker)}</span><span class={`kind${off('kind')}`}>{hide(doc.kind)}</span></span>
    <span class={`when${off('date')}`}>{hide(dated(doc, long))}</span>
    <span class="sum">{amount && hide(money(amount))}</span>
    {hit && <Reason hit={hit} words={words} open={passage => open(doc, passage)} />}
  </li>;
}

/** Why a paper was found, under its row. */
function Reason({ hit, words, open }: { hit: Hit; words: string[]; open: (passage: Hit['passages'][number]) => void }) {
  const { hide } = useRedaction();
  const [first] = hit.passages;
  const off = hit.off && !['date', 'kind'].includes(hit.off) && hit.off;
  if (!off && !hit.inDescription && !hit.lines.length && !first) return null;
  return <div class="why">
    {off && <small class="off">{hide(off)}</small>}
    {hit.inDescription && <small>Description</small>}
    {hit.lines.length > 0 && first && <b>Page {first.page}</b>}
    {hit.lines.length ? <ul class="bought">{hit.lines.map((line, i) =>
      <li key={i}><span><Passage text={line.name} words={words} /></span><b>{hide(money(line.amount))}</b></li>)}</ul> :
      first && <p><b>Page {first.page}</b> <Passage text={first.text} words={words} /></p>}
    {hit.passages.length > 1 && <div class="also">{hit.passages.slice(1, 4).map(passage =>
      <button key={passage.page} onClick={() => open(passage)}>Page {passage.page}</button>)}</div>}
  </div>;
}

function Rows({ papers, hits, words, open, current, wide, layout }: {
  papers: Card[]; hits?: Map<string, Hit>; words: string[]; open: Open; current?: string; wide: boolean; layout: string;
}) {
  const chunks = useMemo(() => Array.from({ length: Math.ceil(papers.length / CHUNK) }, (_, i) => papers.slice(i * CHUNK, (i + 1) * CHUNK)), [papers]);
  return <div class="slips">{chunks.map((docs, i) =>
    <Near key={i} start={!i} wide={wide} layout={layout} height={`calc(${docs.length} * var(--slip))`}
      stay={docs.some(doc => doc.id === current)}>
      {() => <ul>{docs.map(doc => <Row key={doc.id} doc={doc} hit={hits?.get(doc.id)} words={words} open={open} current={doc.id === current} />)}</ul>}
    </Near>)}</div>;
}

const heads: Record<Column, string> = { title: 'Title', sender: 'Sender', kind: 'Kind', date: 'Date', amount: 'Amount' };

function Heads({ ask, change }: { ask: Ask; change: Change }) {
  const now = defaultSort(ask);
  return <div class="heads" role="group" aria-label="Sort"><span />{columns.map(column => {
    const way = now === column ? 'up' : now === `-${column}` ? 'down' : undefined;
    return <button key={column} class={column === 'amount' ? 'plain last' : 'plain'} aria-label={`Sort by ${column}`} aria-pressed={!!way} onClick={() => change({ sort: nextSort(ask, column) })}>
      {heads[column]}{way && <Icon name={way} />}
    </button>;
  })}</div>;
}

const COVERS = 24;
const AT_ONCE = 100;

/** `byDate`: they are in that order, so the day is shown also when it is that of the upload. */
function Covers({ papers, open, current, byDate }: { papers: Card[]; open: Open; current?: string; byDate: boolean }) {
  const { hide } = useRedaction();
  const [room, setRoom] = useState(COVERS);
  const end = useRef<HTMLLIElement>(null);
  const drawn = Math.max(room, papers.findIndex(doc => doc.id === current) + 1);
  const more = drawn < papers.length;
  useEffect(() => {
    if (!more) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setRoom(drawn + COVERS);
    }, { root: end.current!.parentElement, rootMargin: '0px 100%' });
    observer.observe(end.current!);
    return () => observer.disconnect();
  }, [drawn, more]);
  return <ul class="covers">{papers.slice(0, drawn).map(doc => <li key={doc.id} data-id={doc.id}
    class={['cover', doc.editions?.length && 'several', current === doc.id && 'current'].filter(Boolean).join(' ')}>
    <button class="over" aria-label={hide(doc.title, true)} onClick={() => open(doc)} />
    <Sheet doc={doc} cover={doc} unread={!doc.ready} />
    <b>{hide(doc.short ?? doc.title)}</b>
    {doc.ready < doc.pages ? <><small>{doc.ready} of {doc.pages}</small><progress max={doc.pages} value={doc.ready} aria-label="Reading" /></> :
      <small>{hide((doc.date || byDate) && dated(doc, long) || pageCount(doc.pages))}{doc.editions && `, ${doc.editions.length} editions`}</small>}
  </li>)}{more && <li class="cover" ref={end} />}</ul>;
}

function Shelves({ papers, all, ranked, hits, words, showLink, wide, ...list }: ListProps & {
  papers: Card[]; all: boolean; ranked: boolean; hits?: Map<string, Hit>; words: string[]; showLink: ShowLink; wide: boolean;
}) {
  const { hide } = useRedaction();
  const rows = useMemo(() => {
    const rows = shelves(papers, all);
    return all && !ranked ? rows.sort((a, b) => a.name.localeCompare(b.name)) : rows;
  }, [papers, all, ranked]);
  let before = 0;
  const heading = (thing: Link) => <>
    <button class="plain" onClick={() => showLink(thing)}><Icon name="asset" />{hide(thing.name)}</button><span class="path">{hide(thing.model)}</span>
  </>;
  return <div class="shelves">{rows.map(({ name, thing, papers }) => {
    const found = papers.filter(doc => hits?.has(doc.id));
    const isFirst = before < AT_ONCE;
    before += Math.min(papers.length, COVERS);
    const others = found.length ? papers.filter(doc => !hits!.has(doc.id)) : papers;
    return <section class={`shelf-row${papers.length > 3 || found.length ? ' long' : ''}`} key={thing ? `thing:${thing.tag}` : name}>
      <Near start={isFirst} keep stay={!!found.length || papers.some(doc => doc.id === list.current)} wide={wide} height="var(--shelf)">{() => <>
        <h2>{thing ? heading(thing) : hide(name)}{all && <small>{papers.length.toLocaleString('en-US')}</small>}</h2>
        {found.length > 0 && <ul class="hits">{found.map(doc => <Entry key={doc.id} {...list} doc={doc} hit={hits!.get(doc.id)!} words={words} />)}</ul>}
        {others.length > 0 && <Covers papers={others} open={list.open} current={list.current} byDate={all} />}
      </>}</Near>
    </section>;
  })}</div>;
}

export function Library({ catalog, ask, change, results: given, found, wide, room, panel, tools, showLink, deleted, ...list }: ListProps & {
  catalog: Catalog; ask: Ask; change: Change; results?: Results; found: Answer; wide: boolean; room: number; panel: boolean;
  tools?: ComponentChildren; showLink: ShowLink; deleted: () => void;
}) {
  const { match, hide } = useRedaction();
  const results = useMemo(() => given && coverResults(given, ask.q, match), [given, ask.q, match]);
  const chips = useChips(catalog.papers, ask, change);
  const clear = () => change(nothing);
  const filtered = chips.length > 0;
  const asked = !!ask.q || filtered;
  const { shown, almost, counts } = found;
  const hits = useMemo(() => results && new Map([...results.found, ...results.almost].map(hit => [hit.id, hit])), [results]);
  const words = results?.words ?? [];
  const isWideList = room - (panel ? PANEL : 0) >= COLUMNS;
  const draw = (papers: Card[], first = true) => ask.view === 'list' ?
    <>{first && isWideList && <Heads ask={ask} change={change} />}<Rows papers={papers} hits={hits} words={words} open={list.open} current={list.current} wide={wide} layout={`${room} ${panel}`} /></> :
    <Shelves {...list} papers={asked ? papers : catalog.papers} all={asked} ranked={!!ask.q && !ask.sort} hits={hits} words={words} showLink={showLink} wide={wide} />;
  const inside = asked || ask.view === 'list' ? deleted : undefined;
  const isClosest = !shown.length && almost.length > 0;
  return <div class={`library ${ask.view === 'list' ? 'as-list' : 'as-shelves'}${isWideList ? ' in-columns' : ''}${panel ? ' with-panel' : ''}`}>
    {panel && <aside class="filter-panel" aria-label="Filters"><Filters papers={catalog.papers} ask={ask} change={change} counts={counts} deleted={inside} /></aside>}
    <div class="shown">
      {tools}
      <Chips chips={chips} clear={clear} />
      {!isClosest && <section class={ask.q ? 'results' : undefined}>
        {(asked || ask.view === 'list') && shown.length > 0 && <h2 class="total">{ask.q && results?.understood ? <>{hide(results.understood, true)} <small>{count(shown.length)}</small></> :
          <small>{count(shown.length)}</small>}</h2>}
        {shown.length > 0 || !asked ? draw(shown) :
          <div class="nothing"><h2>No such paper</h2><button onClick={() => change({ ...nothing, q: '' })}>Show all</button></div>}
      </section>}
      {almost.length > 0 && <section class="results"><h2>{isClosest ? 'Closest' : 'Almost'}</h2>{draw(almost, isClosest)}</section>}
      {!inside && <button class="plain trash-link" onClick={deleted}><Icon name="restore" />Deleted</button>}
    </div>
  </div>;
}

/** Keeps the sheet in what a keyboard leaves free. Safari lays it over the page without a word to the styles. */
function useKeyboardRoom(content: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const sheet = content.current!.closest('dialog')!;
    const viewport = window.visualViewport;
    if (!viewport) return;
    const fit = () => {
      const isTyping = sheet.contains(document.activeElement) && !!document.activeElement?.matches('input');
      const hidden = isTyping && viewport.scale === 1 && viewport.height > 0 ? innerHeight - viewport.height : 0;
      const top = Math.max(0, viewport.offsetTop);
      sheet.toggleAttribute('data-keyboard', hidden > 1);
      sheet.style.setProperty('--over', `${hidden > 1 ? top : 0}px`);
      sheet.style.setProperty('--under', `${hidden > 1 ? Math.max(0, hidden - top) : 0}px`);
    };
    const later = () => requestAnimationFrame(fit);
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    sheet.addEventListener('focusin', fit);
    sheet.addEventListener('focusout', later);
    return () => {
      viewport.removeEventListener('resize', fit);
      viewport.removeEventListener('scroll', fit);
      sheet.removeEventListener('focusin', fit);
      sheet.removeEventListener('focusout', later);
    };
  }, []);
}

export function FilterSheet({ catalog, ask, change, found, deleted, close }: {
  catalog: Catalog; ask: Ask; change: Change; found: Answer; deleted?: () => void; close: () => void;
}) {
  const content = useRef<HTMLDivElement>(null);
  useKeyboardRoom(content);
  return <Dialog title="Filters" look="filter-sheet" close={close}
    tools={filterCount(ask) > 0 && <button class="plain" onClick={() => change(nothing)}>Clear all</button>}>
    <div class="scroll" ref={content}><Filters papers={catalog.papers} ask={ask} change={change} counts={found.counts} deleted={deleted} /></div>
    <button class="primary" onClick={close}>{count(found.shown.length)}</button>
  </Dialog>;
}
