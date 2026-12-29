import { useRedaction } from './cover.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { TargetedPointerEvent } from 'preact';
import type { Card, Catalog, Hit, Key, Link, Results } from '../shared/types.js';
import { api } from './api.js';
import { Correction, editor, type Decisions } from './decisions.js';
import { useLoad, useMedia } from './hooks.js';
import { Icon } from './icons.js';
import { Sheet } from './pages.js';
import { label, long, marked, money, monthIndex, monthKey, monthName, pageCount, periodName, shelves, short, weekday, yearStep, type Timeline } from './rules.js';
import { Amount, ErrorMessage, type Open, type ShowLink } from './ui.js';

const olderRoom = 7;

function scale(time: Timeline, today: string, upright: boolean) {
  const now = monthIndex(today);
  const dated = [...time.months.keys()];
  const low = Math.min(now - 29, monthIndex(dated.at(-1) ?? today));
  const newest = monthIndex(dated.find(key => key <= today) ?? today);
  const high = Math.max(now + 6, monthIndex(dated[0] ?? today));
  const start = Math.max(low, (Math.floor(newest / 12) - 2) * 12);
  const older = dated.filter(key => monthIndex(key) < start).reverse();
  const recent: string[] = [];
  function addMonth(i: number) {
    const key = monthKey(i);
    const year = key.slice(0, 4);
    if (key.endsWith('-01') && time.months.has(year)) recent.push(year);
    recent.push(key);
  }
  for (let i = start; i <= newest; i++) addMonth(i);
  const resume = newest < now - 29 ? now - 5 : newest + 1;
  for (let i = resume; i <= high; i++) addMonth(i);
  const room = older.length ? olderRoom : 0;
  const total = recent.length + room;
  const months = [...older, ...recent];
  function at(share: number) {
    const position = (upright ? 1 - share : share) * total;
    if (position < room) return older[Math.floor(position / room * older.length)]!;
    return recent[Math.min(recent.length - 1, Math.floor(position - room))]!;
  }
  const first = older[0]?.slice(0, 4);
  const archive = first === older.at(-1)?.slice(0, 4) ? first : 'Older';
  const years = new Map<string, string[]>();
  if (!upright && archive) years.set(archive, older);
  for (const key of upright ? [...recent].reverse() : recent) {
    const year = key.slice(0, 4);
    if (!years.has(year)) years.set(year, []);
    years.get(year)!.push(key);
  }
  if (upright && archive) years.set(archive, older);
  return { years, months, older, at, low, high };
}

export function Strip({ time, today, upright, seen, matches, travel }: {
  time: Timeline; today: string; upright: boolean; seen: string; matches?: Set<string>; travel: (key: string) => void;
}) {
  const [at, setAt] = useState<{ key: string; share: number }>();
  const { years, months, older, at: monthAt, low, high } = useMemo(() => scale(time, today, upright), [time, today, upright]);
  const step = yearStep(years.size, upright ? 24 : 9);
  const named = (year: string) => year === 'Older' || Number(year) % step === 0;
  function slide(e: TargetedPointerEvent<HTMLDivElement>) {
    const node = e.currentTarget;
    if (e.type === 'pointerdown') node.setPointerCapture(e.pointerId);
    else if (!node.hasPointerCapture(e.pointerId)) return;
    const rect = node.getBoundingClientRect();
    const share = Math.max(0, Math.min(1, upright ? (e.clientY - rect.top) / rect.height : (e.clientX - rect.left) / rect.width));
    const key = monthAt(share);
    if (key !== at?.key) {
      setAt({ key, share });
      travel(key);
    }
  }
  function month(key: string) {
    const docs = time.months.get(key) ?? [];
    const look = [
      seen === key && !matches && 'seen', matches && docs.some(p => matches.has(p.id)) && 'asked',
      key.length === 7 && key > today.slice(0, 7) && time.ahead.some(event => event.deadline.startsWith(key)) && 'ahead',
      key === today.slice(0, 7) && 'now',
    ].filter(Boolean).join(' ');
    return <i key={key} class={look} style={{ '--size': `${Math.min(upright ? 62 : 85, docs.length * 14)}%` }}>
      {upright && <span>{key.length === 4 ? key : monthName(key).slice(0, 3)}</span>}
    </i>;
  }
  const share = (at?.share ?? 0) * 100;
  const focus = at?.key ?? seen;
  const weight = (entries: string[]) => entries === older ? olderRoom : entries.length;
  function bars(entries: string[]) {
    if (entries !== older) return entries.map(month);
    const asked = matches && older.some(key => time.months.get(key)!.some(p => matches.has(p.id)));
    const active = older.includes(focus);
    return <i class={asked ? 'asked' : active && !matches ? 'seen' : ''} style={{ flex: olderRoom, '--size': '20%' }}>
      {upright && <span>{active ? periodName(focus) : 'Older'}</span>}
    </i>;
  }
  return <div class={`strip ${upright ? 'upright' : 'flat'}${step > 1 ? ' sparse' : ''}`} onPointerDown={slide} onPointerMove={slide}
    onLostPointerCapture={() => setAt(undefined)} role="slider" tabIndex={0} aria-label="Month" aria-valuemin={low}
    aria-valuemax={high} aria-valuenow={monthIndex(focus)} aria-valuetext={periodName(focus)}
    aria-orientation={upright ? 'vertical' : 'horizontal'} onKeyDown={e => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const dir = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 1;
      const next = months[months.indexOf(focus) + dir];
      if (next) travel(next);
    }}>
    {upright ? [...years].map(([year, entries]) => <div key={year} class={`year${named(year) ? '' : ' unnamed'}`} style={{ flex: weight(entries) }}>
      <b>{named(year) && year}</b><div class="bars">{bars(entries)}</div>
    </div>) : <>
      <div class="bars">{[...years.values()].map(bars)}</div>
      <div class="years">{[...years].map(([year, entries]) => <span key={year} class={named(year) ? '' : 'unnamed'} style={{ flex: weight(entries) }}>
        {named(year) && <b>{year}</b>}
      </span>)}</div>
      {at !== undefined && <b class="bubble" style={{ left: `${share}%`, translate: `${-share}% 0` }}>{periodName(focus)}</b>}
    </>}
  </div>;
}

const Day = ({ date, small }: { date: string; small: string }) => <span class="day"><b>{Number(date.slice(8))}</b><small>{small}</small></span>;

function Passage({ text = '', words }: { text?: string; words: string[] }) {
  const { hide } = useRedaction();
  const safe = hide(text);
  if (typeof safe !== 'string') return <>{safe}</>;
  return <>{marked(safe, words).map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)}</>;
}

interface ListProps {
  open: Open;
  current?: string;
  decisions: Decisions;
  version: number;
}

function Entry({ doc, open, first, current, decisions, version, hit, words = [] }: ListProps & {
  doc: Card; first?: boolean; hit?: Hit; words?: string[];
}) {
  const { hide } = useRedaction();
  const [fix, setFix] = useState<Key>();
  const ref = useRef<HTMLLIElement>(null);
  const [right, setRight] = useState(false);
  const detail = useLoad(fix ? doc.id : undefined, version, api.detail);
  useLayoutEffect(() => { setFix(undefined); }, [decisions.done]);
  useLayoutEffect(() => {
    if (fix) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [fix, detail]);
  const firstHit = hit?.passages[0];
  const look = ['entry', hit && 'found', fix && 'fixing', right && 'right', current === doc.id && 'current'].filter(Boolean).join(' ');
  function guess(key: Key, text: string) {
    if (!doc.unsure.includes(key)) return hide(text);
    return <button class="guess" aria-label={`${hide(text, true)}, not certain`} aria-expanded={fix === key} onClick={() => {
      const node = ref.current!;
      setRight(node.getBoundingClientRect().left + 370 > node.closest('.time')!.getBoundingClientRect().right);
      setFix(fix === key ? undefined : key);
    }}><span>{hide(text)}</span><b>?</b></button>;
  }
  const extra = doc.unsure.find(key => !key.startsWith('line:') && !(key === 'sender' && doc.sender || key === 'date' && doc.date || key === 'kind' && doc.kind));
  return <li class={look} ref={ref} data-id={doc.id} onKeyDown={e => {
    if (e.key !== 'Escape' || !fix || e.isComposing) return;
    e.stopPropagation();
    ref.current!.querySelector<HTMLElement>('.guess[aria-expanded="true"]')?.focus();
    setFix(undefined);
  }}>
    <button class="over" aria-label={hide(doc.title, true) + (firstHit ? `, page ${firstHit.page}` : '')}
      aria-current={current === doc.id ? 'true' : undefined} onClick={() => open(doc, firstHit)} />
    {!hit && (first && doc.date?.length === 10 ? <Day date={doc.date} small={weekday(doc.date)} /> : <span class="day none" />)}
    <Sheet doc={doc} cover={hit && !firstHit ? doc : undefined} page={firstHit?.page} places={firstHit?.places} unread={doc.ready < (firstHit?.page ?? 1)} />
    <div class="words">
      {doc.date && <span class={`date${doc.unsure.includes('date') ? ' rough' : ''}${hit?.off === 'date' ? ' off' : ''}`}>{guess('date', hit ? long(doc.date) : short(doc.date))}</span>}
      {firstHit && <span class="page-found">Page {firstHit.page}</span>}
      {hit?.inDescription && <span class="page-found">Description</span>}
      <h3>{hide(doc.title)}</h3>
      <div class="meta">
        {doc.sender && <span>{guess('sender', doc.sender)}</span>}<span class={hit?.off === 'kind' ? 'off' : ''}>{guess('kind', doc.kind)}</span>
        {extra && guess(extra, label(extra, doc.kind))}
      </div>
      {!fix && <Amount doc={doc} />}
      {hit ? <>
        {hit.off && !['date', 'kind'].includes(hit.off) && <small class="off">{hide(hit.off)}</small>}
        {hit.lines.length ? <ul class="passage bought">{hit.lines.map((line, i) =>
          <li key={i}><span><Passage text={line.name} words={words} /></span><b>{hide(money(line.amount))}</b></li>)}</ul> :
          <p class="passage"><Passage text={firstHit?.text ?? doc.summary} words={words} /></p>}
        {hit.passages.length > 1 && <div class="also">{hit.passages.slice(1, 4).map(p =>
          <button key={p.page} onClick={() => open(doc, p)}>Page {p.page}</button>)}</div>}
      </> : !fix && <p class={`gist${doc.amount ? ' brief' : ''}`}>{hide(doc.summary)}</p>}
    </div>
    {fix && <div class="fix">
      <button class="plain dismiss" aria-label="Cancel" onClick={() => setFix(undefined)}><Icon name="close" /></button>
      {detail?.data && <Correction key={fix} edit={editor(detail.data, fix, decisions)} />}
      {detail?.error && !detail.data && <ErrorMessage error={detail.error} retry={() => setFix(undefined)} />}
    </div>}
  </li>;
}

/** Draws its papers when they come near, and keeps them from then on. Until then each has an empty place. */
function Period({ month, papers, gap, wide, asked, ...list }: ListProps & {
  month: string; papers: Card[]; gap: number; wide: boolean; asked: boolean;
}) {
  const { hide } = useRedaction();
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const current = papers.some(doc => doc.id === list.current) ? list.current : undefined;
  const drawn = near || asked || !!current;
  // The same entries again are not drawn again, which counts when the strip passes a hundred months.
  const entries = useMemo(() => papers.map((doc, n) => drawn ?
    <Entry key={doc.id} {...list} current={current} doc={doc} first={papers[n - 1]?.date !== doc.date} /> :
    <li key={doc.id} class="entry later" data-id={doc.id} />), [papers, drawn, current, list.decisions, list.version]);
  useEffect(() => {
    if (drawn) return setNear(true);
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setNear(true);
    }, { root: wide ? ref.current!.closest('.time') : null, rootMargin: '100% 0px' });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [drawn, wide]);
  return <div class="period" ref={ref}>
    {gap > 0 && <div class="gap" style={{ '--gap': `${Math.min(gap, 4) * .6}rem` }} />}
    <section class="month" data-month={month}><h2>{month.length === 4 ? hide(month) : <>{hide(monthName(month))} <span>{hide(month.slice(0, 4))}</span></>}</h2>
      <ul class="cards">{entries}</ul>
    </section>
  </div>;
}

/** Draw the target and the month above it before scrolling. Months below cannot shift the target. */
export function Dates({ time, today, wide, at, ...list }: ListProps & { time: Timeline; today: string; wide: boolean; at?: string }) {
  const { hide } = useRedaction();
  const [all, setAll] = useState(false);
  const small = useMedia('(width < 35rem)');
  const ahead = small && !all ? time.ahead.slice(-2) : time.ahead;
  const months = [...time.months];
  const past = months.filter(([month]) => month > today.slice(0, 7)).length;
  const goal = at ? months.findIndex(([month]) => month <= at) : -1;
  const periods = months.map(([month, papers], i) => {
    const gap = i && i !== past ? monthIndex(months[i - 1]![0]) - monthIndex(month) - 1 : 0;
    return <Period key={month} {...list} month={month} papers={papers} gap={gap} wide={wide}
      asked={i === goal || i === goal - 1} />;
  });
  return <>
    {ahead.length > 0 && <section class="month ahead"><h2>Ahead
      {ahead.length < time.ahead.length && <button class="plain" onClick={() => setAll(true)}>{time.ahead.length - ahead.length} more</button>}
    </h2><ul>{ahead.map(({ doc, kind, date }) =>
      <li key={doc.id + kind}><button class="coming" onClick={() => list.open(doc)}>
        {date.length === 10 ? <Day date={date} small={short(date).slice(0, 3)} /> : <span class="period-date">{hide(long(date))}</span>}<span>{hide(doc.title)}</span>
        {kind === 'due' && doc.amount ? <Amount doc={doc} /> : <b>{label(kind)}</b>}
      </button></li>)}</ul></section>}
    {periods.slice(0, past)}
    <div key="today" class="today"><i /><b>Today</b><span>{weekday(today)}, {short(today)}</span></div>
    {periods.slice(past)}
  </>;
}

export function Found({ catalog, results, clear, ...list }: ListProps & { catalog: Catalog; results: Results; clear: () => void }) {
  const { hide } = useRedaction();
  const byId = new Map(catalog.papers.map(doc => [doc.id, doc]));
  const group = (title: string, hits: Hit[]) => <section class="results">
    <h2>{title}</h2><ul>{hits.map(hit => {
      const doc = byId.get(hit.id);
      return doc && <Entry key={hit.id} {...list} doc={doc} hit={hit} words={results.words} />;
    })}</ul>
  </section>;
  if (!results.found.length && results.almost.length) return group('Closest', results.almost);
  return <>
    {group(hide(results.understood, true), results.found)}
    {!results.found.length && <div class="nothing"><h2>No such paper</h2><button onClick={clear}>Show all</button></div>}
    {!!results.almost.length && group('Almost', results.almost)}
  </>;
}

export function Library({ catalog, open, current, showLink }: {
  catalog: Catalog; open: Open; current?: string; showLink: ShowLink;
}) {
  const { hide } = useRedaction();
  function heading(thing: Link) {
    return <><button class="plain" onClick={() => showLink(thing)}><Icon name="asset" />{hide(thing.name)}</button><span class="path">{hide(thing.model)}</span></>;
  }
  return <div class="library"><div class="shelves">
    {shelves(catalog.papers).map(({ name, thing, papers }) =>
      <section class="shelf-row" key={thing?.tag ?? name}>
        <h2>{thing ? heading(thing) : hide(name)}</h2>
        <ul class="covers">{papers.map(doc => <li key={doc.id} data-id={doc.id}
          class={['cover', doc.editions?.length && 'several', current === doc.id && 'current'].filter(Boolean).join(' ')}>
          <button class="over" aria-label={hide(doc.title, true)} onClick={() => open(doc)} />
          <Sheet doc={doc} cover={doc} unread={!doc.ready} />
          <b>{hide(doc.short ?? doc.title)}</b>
          {doc.ready < doc.pages ? <><small>{doc.ready} of {doc.pages}</small><progress max={doc.pages} value={doc.ready} aria-label="Reading" /></> :
            <small>{doc.date ? hide(long(doc.date)) : pageCount(doc.pages)}{doc.editions && `, ${doc.editions.length} editions`}</small>}
        </li>)}</ul>
      </section>)}
  </div></div>;
}
