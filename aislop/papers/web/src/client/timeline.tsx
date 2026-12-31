import { useRedaction } from './cover.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { TargetedPointerEvent } from 'preact';
import type { Card, Hit, Key } from '../shared/types.js';
import { Correction, editor, useEditing, type Decisions } from './decisions.js';
import { useMedia } from './hooks.js';
import { Icon } from './icons.js';
import { Sheet } from './pages.js';
import { queries, useServer } from './server.js';
import { dated, label, long, marked, money, monthIndex, monthKey, monthName, periodName, placed, short, weekday, yearStep, type Timeline } from './rules.js';
import { Amount, ErrorMessage, type Open, also, bought, chosen, over, round } from './ui.js';

const olderRoom = 7;

/** The line of the timeline on a phone, along which the days stand. */
const thread = "before:absolute before:inset-y-0 before:left-[calc(1.3rem-1px)] before:border-0 before:border-l-2 before:border-line before:content-[''] fold:before:hidden";
const name = 'font-condensed text-lg leading-tight';

function scale(time: Timeline, today: string) {
  const now = monthIndex(today);
  const filled = [...time.months.keys()];
  const low = Math.min(now - 29, monthIndex(filled.at(-1) ?? today));
  const newest = monthIndex(filled.find(key => key <= today) ?? today);
  const high = Math.max(now + 6, monthIndex(filled[0] ?? today));
  const start = Math.max(low, (Math.floor(newest / 12) - 2) * 12);
  const older = filled.filter(key => monthIndex(key) < start).reverse();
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
    const position = share * total;
    if (position < room) return older[Math.floor(position / room * older.length)]!;
    return recent[Math.min(recent.length - 1, Math.floor(position - room))]!;
  }
  /** Beside the name of its year, and not over that of the next one. */
  function under(key: string) {
    const i = recent.indexOf(key);
    if (i < 0) return { left: '0' };
    return Number(key.slice(5)) > 6 ? { right: `${(1 - (room + i + 1) / total) * 100}%` } : { left: `${(room + i) / total * 100}%` };
  }
  const first = older[0]?.slice(0, 4);
  const archive = first === older.at(-1)?.slice(0, 4) ? first : 'Older';
  const years = new Map<string, string[]>();
  if (archive) years.set(archive, older);
  for (const key of recent) {
    const year = key.slice(0, 4);
    if (!years.has(year)) years.set(year, []);
    years.get(year)!.push(key);
  }
  return { years, months, older, at, under, low, high };
}

const bar = "relative h-full flex-1 before:absolute before:min-h-0.5 before:min-w-0.5 before:content-['']";
const filled = 'before:inset-x-[18%] before:bottom-0 before:h-[max(2px,var(--size))] before:rounded-[2px] desk:before:inset-x-0 desk:before:mx-auto desk:before:w-[min(64%,1.1rem)]';
const dot = 'before:inset-x-0 before:bottom-1 before:m-auto before:size-[0.45rem] before:rounded-full before:border-2 before:border-quiet before:bg-transparent!';
const dim = 'before:bg-quiet before:opacity-55';
const shown = 'seen before:bg-ink';
const found = 'asked bg-label before:bg-on-label';

/** `wide`: names the month that is in view, and the one under the mouse. */
export function Strip({ time, today, wide, seen, matches, travel }: {
  time: Timeline; today: string; wide: boolean; seen: string; matches?: Set<string>; travel: (key: string) => void;
}) {
  const { hide } = useRedaction();
  const [at, setAt] = useState<{ key: string; share: number }>();
  const [over, setOver] = useState<{ key: string; share: number }>();
  const { years, months, older, at: monthAt, under, low, high } = useMemo(() => scale(time, today), [time, today]);
  const step = yearStep(years.size, 9);
  const named = (year: string) => year === 'Older' || Number(year) % step === 0;
  function slide(e: TargetedPointerEvent<HTMLDivElement>) {
    const node = e.currentTarget;
    const rect = node.getBoundingClientRect();
    const share = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const key = monthAt(share);
    if (e.type === 'pointerdown') node.setPointerCapture(e.pointerId);
    else if (!node.hasPointerCapture(e.pointerId)) {
      if (e.pointerType === 'mouse' && key !== over?.key) setOver({ key, share });
      return;
    }
    if (key !== at?.key) {
      setAt({ key, share });
      travel(key);
    }
  }
  function month(key: string) {
    const docs = time.months.get(key) ?? [];
    const asked = matches && docs.some(p => matches.has(p.id));
    const ahead = key.length === 7 && key > today.slice(0, 7) && time.ahead.some(event => event.deadline.startsWith(key));
    const look = [
      bar, ahead ? dot : filled, asked ? found : seen === key && !matches ? shown : ahead ? '' : dim,
      key === today.slice(0, 7) && 'now border-r-2 border-ink', wide && !at && over?.key === key && (asked ? 'over' : 'over bg-fill'),
    ].filter(Boolean).join(' ');
    return <i key={key} class={look} style={{ '--size': `${Math.min(85, docs.length * 14)}%` }} />;
  }
  const focus = at?.key ?? seen;
  const weight = (entries: string[]) => entries === older ? olderRoom : entries.length;
  function bars(entries: string[]) {
    if (entries !== older) return entries.map(month);
    const asked = matches && older.some(key => time.months.get(key)!.some(p => matches.has(p.id)));
    const active = older.includes(focus);
    return <i class={`${bar} ${filled} ${asked ? found : active && !matches ? shown : dim}`} style={{ flex: olderRoom, '--size': '20%' }} />;
  }
  const pointed = at ?? (wide ? over : undefined);
  return <div class="strip relative mt-3 cursor-pointer touch-pan-y select-none desk:m-0" onPointerDown={slide} onPointerMove={slide} onPointerLeave={() => setOver(undefined)}
    onLostPointerCapture={() => setAt(undefined)} role="slider" tabIndex={0} aria-label="Month" aria-valuemin={low}
    aria-valuemax={high} aria-valuenow={monthIndex(focus)} aria-valuetext={hide(periodName(focus), true)}
    aria-orientation="horizontal" onKeyDown={e => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const dir = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 1;
      const next = months[months.indexOf(focus) + dir];
      if (next) travel(next);
    }}>
    <div class="flex h-8 items-end">{[...years.values()].map(bars)}</div>
    <div class="years flex border-t-[1.5px] border-line font-condensed text-sm leading-tight font-semibold text-quiet">{[...years].map(([year, entries]) => <span key={year} class={`@container min-w-0 whitespace-nowrap ${named(year) ? 'border-l-[1.5px] border-line pl-1' : 'unnamed'}`} style={{ flex: weight(entries) }}>
      {named(year) && <b class="font-semibold @max-[2rem]:invisible">{year}</b>}
    </span>)}</div>
    {wide && !matches && <b class="here pointer-events-none absolute bottom-0 bg-surface px-1 font-condensed text-base leading-tight font-bold whitespace-nowrap" style={under(focus)}>{hide(periodName(focus))}</b>}
    {pointed && <b class="bubble pointer-events-none absolute bottom-full z-4 mb-2 rounded-md bg-ink px-3 py-1 font-condensed text-xl leading-tight font-bold whitespace-nowrap text-ground desk:px-2 desk:text-lg" style={{ left: `${pointed.share * 100}%`, translate: `${-pointed.share * 100}% 0` }}>{hide(periodName(pointed.key))}</b>}
  </div>;
}

const Day = ({ date, small, look }: { date: string; small: string; look: string }) => <span class={`relative grid justify-items-center bg-ground font-condensed leading-tight ${look}`}>
  <b class="text-xl font-bold">{Number(date.slice(8))}</b><small class="text-xs font-semibold">{small}</small></span>;

export function Passage({ text = '', words }: { text?: string; words: string[] }) {
  const { hide } = useRedaction();
  const safe = hide(text);
  if (typeof safe !== 'string') return <>{safe}</>;
  return <>{marked(safe, words).map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)}</>;
}

export interface ListProps {
  keepPlace?: (id: string, day: string) => () => void;
  open: Open;
  current?: string;
  decisions: Decisions;
}

const entry = 'entry relative scroll-mt-[calc(var(--head)+2.5rem)] scroll-mb-[calc(var(--bar)+1rem)]';
const place = `${entry} desk:max-w-[12rem]`;
const card = `${place} grid grid-cols-[2.6rem_3.7rem_minmax(0,1fr)] gap-x-3 pt-2 pb-3 fold:block fold:p-0`;
const hitCard = `${entry} found grid grid-cols-[6.2rem_minmax(0,1fr)] gap-x-4 rounded-md bg-surface p-3`;
const pageFound = 'block font-condensed text-lg leading-tight font-bold';
const correction = 'fix relative z-2 col-span-full mt-2 grid gap-3 rounded-md bg-surface p-3 [&_.pageview]:h-[8.5rem] max-fold:[&_.pageview]:h-[7.6rem] max-fold:[&_.answers_button]:px-2';
/** Over the cards beside it. */
const floating = 'fold:absolute fold:top-[5rem] fold:z-6 fold:m-0 fold:w-[22rem] fold:shadow-[0_0.75rem_2rem_rgb(0_0_0/0.4)] fold:max-desk:short:w-[min(22rem,(100vw-var(--rail))*2/3-1rem)]';

export function Entry({ doc, open, first, current, decisions, hit, words = [], keepPlace }: ListProps & {
  doc: Card; first?: boolean; hit?: Hit; words?: string[];
}) {
  const { hide } = useRedaction();
  const [fix, setFix] = useEditing<Key>(doc, decisions);
  const ref = useRef<HTMLLIElement>(null);
  const [right, setRight] = useState(false);
  const detail = useServer(queries.paper(fix && doc.id));
  useLayoutEffect(() => {
    if (fix) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [fix, detail.data, detail.error]);
  const firstHit = hit?.passages[0];
  const day = placed(doc);
  useLayoutEffect(() => {
    if (fix && day) return keepPlace?.(doc.id, day);
  }, [!!fix]);
  const look = [hit ? hitCard : card, '[&>.sheet]:self-start', fix && !hit && 'max-fold:[&>.sheet]:hidden', current === doc.id && chosen].filter(Boolean).join(' ');
  const off = 'off font-semibold text-warn';
  const date = `date font-condensed text-base leading-tight font-semibold ${hit?.off === 'date' ? 'off text-warn' : 'text-quiet'}`;
  function guess(key: Key, text: string) {
    if (!doc.unsure.includes(key)) return hide(text);
    return <button class="guess" aria-label={`${hide(text, true)}, not certain`} aria-expanded={fix === key} onClick={() => {
      const node = ref.current!;
      setRight(node.getBoundingClientRect().left + 370 > node.closest('.time')!.getBoundingClientRect().right);
      setFix(fix === key ? undefined : key);
    }}><span>{hide(text)}</span><b class={`${round} text-ground`}>?</b></button>;
  }
  const extra = doc.unsure.find(key => !key.startsWith('line:') && !(key === 'sender' && doc.sender || key === 'date' && doc.date || key === 'kind' && doc.kind));
  return <li class={look} ref={ref} data-id={doc.id} onKeyDown={e => {
    if (e.key !== 'Escape' || !fix || e.isComposing) return;
    e.stopPropagation();
    ref.current!.querySelector<HTMLElement>('.guess[aria-expanded="true"]')?.focus();
    setFix(undefined);
  }}>
    <button class={over} aria-label={hide(doc.title, true) + (firstHit ? `, page ${firstHit.page}` : '')}
      aria-current={current === doc.id ? 'true' : undefined} onClick={() => open(doc, firstHit)} />
    {!hit && (first && day?.length === 10 ? <Day date={day} small={weekday(day)} look="self-start pb-1 fold:hidden" /> : <span class="mt-2 size-[0.6rem] justify-self-center rounded-full bg-line fold:hidden" />)}
    <Sheet doc={doc} cover={(hit || !doc.pages) && !firstHit ? doc : undefined} page={firstHit?.page} places={firstHit?.places} unread={doc.ready < (firstHit?.page ?? 1)} />
    <div class={`min-w-0 wrap-anywhere ${hit ? '' : 'fold:mt-2'} ${fix && !hit ? 'max-fold:col-[2/-1]' : ''}`}>
      {doc.date && <span class={`${date} ${hit || doc.unsure.includes('date') ? 'block' : 'hidden fold:block'}`}>{guess('date', hit ? long(doc.date) : short(doc.date))}</span>}
      {!doc.date && doc.added && <span class={`${date} block`}>{hide(dated(doc, hit ? long : short))}</span>}
      {firstHit && <span class={pageFound}>Page {firstHit.page}</span>}
      {hit?.inDescription && <span class={pageFound}>Description</span>}
      <h3 class="line-clamp-2 text-[1.15rem] leading-tight fold:text-[1.05rem]">{hide(doc.title)}</h3>
      <div class={`meta flex flex-wrap items-center gap-x-2 text-[0.925rem] text-quiet ${hit ? '' : 'fold:text-sm'}`}>
        {doc.sender && <span>{guess('sender', doc.sender)}</span>}<span class={hit?.off === 'kind' ? off : ''}>{guess('kind', doc.kind)}</span>
        {extra && guess(extra, label(extra, doc.kind))}
      </div>
      {!fix && <Amount doc={doc} />}
      {hit ? <>
        {hit.off && !['date', 'kind'].includes(hit.off) && <small class={off}>{hide(hit.off)}</small>}
        {hit.lines.length ? <ul class={`passage mt-1 text-base leading-[1.4] ${bought}`}>{hit.lines.map((line, i) =>
          <li key={i}><span><Passage text={line.name} words={words} /></span><b>{hide(money(line.amount))}</b></li>)}</ul> :
          <p class="passage mt-1 text-base leading-[1.4]"><Passage text={firstHit?.text ?? doc.summary} words={words} /></p>}
        {hit.passages.length > 1 && <div class={`mt-2 ${also}`}>{hit.passages.slice(1, 4).map(p =>
          <button key={p.page} onClick={() => open(doc, p)}>Page {p.page}</button>)}</div>}
      </> : !fix && <p class={`mt-0.5 text-sm leading-[1.35] ${doc.amount ? 'line-clamp-1' : 'line-clamp-2'} fold:line-clamp-3`}>{hide(doc.summary)}</p>}
    </div>
    {fix && <div class={`${correction} ${hit ? '' : `${floating} ${right ? 'fold:-right-2' : 'fold:-left-2'}`}`}>
      <button class="absolute top-0 right-0 z-1 min-h-8 min-w-8 p-0" aria-label="Cancel" onClick={() => setFix(undefined)}><Icon name="close" /></button>
      {detail.data && <Correction key={fix} edit={editor(detail.data, fix, decisions)} />}
      {detail.error && !detail.data && <ErrorMessage error={detail.error} retry={() => setFix(undefined)} />}
    </div>}
  </li>;
}

const section = 'month scroll-mt-(--head) desk:grid desk:scroll-mt-0 desk:grid-cols-[7.5rem_minmax(0,1fr)] desk:gap-x-4 desk:py-5';
const heading = `sticky top-(--head) z-3 bg-ground py-2 pl-[3.3rem] fold:pt-3 fold:pl-0 desk:top-0 desk:self-start desk:p-0 desk:text-xl ${thread} ` +
  "after:absolute after:top-4 after:left-[0.95rem] after:size-[0.7rem] after:rounded-full after:bg-line after:content-[''] fold:after:hidden";
const cards = `relative ${thread} fold:grid fold:grid-cols-[repeat(auto-fill,minmax(8.8rem,1fr))] fold:gap-x-4 fold:gap-y-5 fold:pb-3 desk:grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] desk:p-0.5`;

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
    <Entry key={doc.id} {...list} current={current} doc={doc} first={!n || placed(papers[n - 1]!) !== placed(doc)} /> :
    <li key={doc.id} class={`${place} later h-[7rem] fold:h-[19rem]`} data-id={doc.id} />), [papers, drawn, current, list.decisions]);
  useEffect(() => {
    if (drawn) return setNear(true);
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setNear(true);
    }, { root: wide ? ref.current!.closest('.time') : null, rootMargin: '100% 0px' });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [drawn, wide]);
  return <div class="period" ref={ref}>
    {gap > 0 && <div class="ml-[calc(1.3rem-1px)] border-0 border-l-2 border-dashed border-line fold:hidden" style={{ height: `${Math.min(gap, 4) * .6}rem` }} />}
    <section class={`${section} border-line desk:[.period+.period_&]:border-t`} data-month={month}><h2 class={heading}>{month.length === 4 ? hide(month) : <>{hide(monthName(month))} <span class="font-medium text-quiet desk:block desk:text-lg">{hide(month.slice(0, 4))}</span></>}</h2>
      <ul class={cards}>{entries}</ul>
    </section>
  </div>;
}

const coming = 'coming grid min-h-12 w-full justify-stretch gap-3 rounded-none bg-transparent p-0 text-left wrap-anywhere [font:inherit] fold:min-h-touch fold:px-4 fold:py-1 [&>.amount]:flex-nowrap [&>.amount]:whitespace-nowrap';
const comingDay = 'self-center text-quiet *:text-quiet fold:flex fold:flex-row-reverse fold:justify-end fold:gap-1 fold:bg-transparent fold:*:text-lg fold:*:font-semibold fold:*:text-ink';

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
  const deadlines = (items: Timeline['ahead'], future: boolean) => <ul class={`relative ${thread} ${future ? 'before:border-dashed' : ''} fold:overflow-hidden fold:rounded-md fold:bg-surface desk:max-w-[46rem]`}>
    {items.map(({ doc, kind, date, deadline }) =>
      <li key={doc.id + kind} class="border-line fold:not-first:border-t"><button class={`${coming} ${date.length === 10 ? 'grid-cols-[2.6rem_minmax(0,1fr)_auto] fold:grid-cols-[3.4rem_minmax(0,1fr)_auto]' : 'grid-cols-[auto_minmax(0,1fr)_auto]'}`} onClick={() => list.open(doc)}>
        {date.length === 10 ? <Day date={date} small={short(date).slice(0, 3)} look={comingDay} /> : <span class="relative max-w-[6rem] bg-ground font-condensed text-base leading-tight font-semibold text-balance text-quiet fold:bg-transparent">{hide(long(date))}</span>}
        <span class="overflow-hidden text-balance">{!future && <b class={`block ${name} ${deadline < today ? 'text-warn' : ''}`}>{deadline < today ? 'Past due' : `${label(kind)} today`}</b>}{hide(doc.title)}</span>
        {kind === 'due' && doc.amount ? <Amount doc={doc} /> : future && <b class={`${name} font-semibold`}>{label(kind)}</b>}
      </button></li>)}
  </ul>;
  return <>
    {ahead.length > 0 && <section class={`${section} ahead`}><h2 class={`${heading} before:border-dashed after:bg-ground! after:shadow-[inset_0_0_0_2px_var(--line)]`}>Ahead
      {ahead.length < time.ahead.length && <button class="float-right -mt-2 -mb-3 min-h-touch bg-transparent p-0 text-base text-quiet" onClick={() => setAll(true)}>{time.ahead.length - ahead.length} more</button>}
    </h2>{deadlines(ahead, true)}</section>}
    {periods.slice(0, past)}
    <div key="today" class={`today relative flex min-h-10 items-center gap-2 pl-[3.3rem] ${thread} after:ml-1 after:h-0.5 after:flex-1 after:bg-ink after:content-[''] fold:mt-3 fold:pl-0 desk:m-0`}>
      <i class="absolute left-[0.7rem] size-[1.2rem] flex-none rounded-full border-3 border-ink bg-label fold:static" /><b class="font-condensed text-xl leading-tight font-bold">Today</b><span class={`${name} font-medium text-quiet`}>{weekday(today)}, {short(today)}</span></div>
    {time.current.length > 0 && deadlines(time.current, false)}
    {periods.slice(past)}
  </>;
}
