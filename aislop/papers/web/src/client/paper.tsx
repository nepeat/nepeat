import { useRedaction } from './cover.js';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Card, Field, Hit, Link, Paper } from '../shared/types.js';
import { api } from './api.js';
import type { Action } from './arrange.js';
import { sorted } from './asking.js';
import { Bill, Price } from './bill.js';
import { Correction, editor, useFieldEditor, type Decisions } from './decisions.js';
import { Description } from './description.js';
import { Icon } from './icons.js';
import { Inventory } from './inventory.js';
import { Sheet } from './pages.js';
import { Paystub } from './paystub.js';
import { dated, isReceipt, label, long, pageCount, shelves, short, shown } from './rules.js';
import { queries, useServer } from './server.js';
import type { Open, ShowLink } from './ui.js';
import { Viewer } from './viewer.js';
import { answers, ErrorMessage, outlined, path, slider } from './ui.js';

/** Also without the paper, while it loads. */
export const look = 'paper fixed top-0 right-0 bottom-(--bar) left-(--rail) z-5 overflow-y-auto overscroll-contain bg-ground pt-[max(0.75rem,var(--inset-top))] pr-(--end) pb-[calc(var(--foot)+1.25rem)] pl-(--start) wrap-anywhere focus-visible:outline-none ' +
  'desk:static desk:col-start-3 desk:row-start-2 desk:border-l desk:border-line desk:p-5';
const heading = 'mt-6 mb-2';
const choices = 'choices mb-3 grid gap-2 [&_.pageview]:h-[9rem]';
/** Text that is a button, and looks like one only under a mouse. */
const editable = 'plain block min-h-touch text-left [font:inherit] hover:underline hover:decoration-dotted hover:underline-offset-[0.15em] desk:min-h-0';
const action = 'min-w-touch p-0 desk:bg-transparent';
const unsure = <b class="unsure ml-1 text-warn">?</b>;

function Facts({ doc, decisions }: { doc: Paper; decisions: Decisions }) {
  const { hide, match } = useRedaction();
  const { active, toggle, escape } = useFieldEditor<Field>(doc, decisions);
  const fields: Field[] = ['sender', 'number', 'recipient', 'message', 'tracking', 'event', 'date', 'kind', 'maker', 'model', 'due', 'ends'];
  const dates = (['date', 'due', 'ends'] as const).filter(key => !doc[key] && !doc.fields[key]?.unsure && active !== key && !(key === 'date' && doc.emailed));
  if (doc.kind !== 'Paystub') fields.push('gross', 'amount');
  return <>
    <dl class="facts border-t border-line">{fields.map(field => {
      const value = doc.fields[field];
      const emailed = field === 'date' && !doc.date && doc.emailed;
      const writable = emailed || field === 'number' && isReceipt(doc) || doc.kind === 'Postcard' && ['sender', 'recipient', 'message'].includes(field);
      if (active !== field && ((!value?.value && !value?.unsure && !writable && field !== 'kind') || (field === 'amount' && doc.lines?.length))) return null;
      return <div key={field} class={`grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 border-b border-line ${active === field ? 'pb-3' : ''}`}>
        <dt class="text-quiet">{emailed ? 'Emailed' : label(field)}</dt>
        <dd class="min-w-0"><button class="value min-h-touch w-full justify-start rounded-none bg-transparent px-0 py-1 text-left wrap-anywhere [font:inherit] [&>.icon]:ml-auto [&>.icon]:size-4 [&>.icon]:text-quiet" aria-label={field === 'number' && !value?.value ? 'Add receipt number' : emailed ? `Emailed ${hide(long(emailed), true)}, add date` : undefined} {...toggle(field)}>
          {field === 'kind' && doc.kind === 'Payment' && !match?.(doc.kind).length && <span class="text-quiet [&>.icon]:size-4"><Icon name="swap" /></span>}
          <span class="min-w-0 whitespace-pre-wrap">{value?.value ? hide(shown(field, value.value)) : emailed ? hide(long(emailed)) : value?.unsure ? 'Unknown' : field === 'kind' ? hide(doc.kind) : 'Add'}</span>
          {value?.unsure && unsure}<Icon name="edit" />
        </button></dd>
        {active === field && <dd class={`${choices} col-span-full min-w-0 py-2`} onKeyDown={escape}><Correction edit={editor(doc, field, decisions)} /></dd>}
      </div>;
    })}</dl>
    {dates.length > 0 && <div class={`dating mt-3 ${answers}`}>{dates.map(key => {
      const title = key === 'date' ? 'Date' : key === 'due' ? 'Due date' : 'End date';
      return <button key={key} class={outlined} aria-label={`Add ${title.toLowerCase()}`} {...toggle(key)}><Icon name="add" />{title}</button>;
    })}</div>}
  </>;
}

function Linked({ link, icon, showLink }: { link: Link; icon: 'asset' | 'bin'; showLink: ShowLink }) {
  const { hide } = useRedaction();
  return <li><button class="row" onClick={() => showLink(link)}><Icon name={icon} />
    <span class="row-main"><span class="row-title">{hide(link.name)} <span class="name-tag">{hide(link.tag)}</span></span>
      <span class={path}>{hide([...link.path, link.model].filter(Boolean).join(' › '))}</span></span>
    <Icon name="chevron" />
  </button></li>;
}

function related(doc: Paper, papers: Card[]) {
  if (!doc.date) {
    const shelf = shelves(sorted(papers, '-date')).find(s => s.papers.some(p => p.id === doc.id));
    if (!shelf) return [];
    const at = shelf.papers.findIndex(p => p.id === doc.id);
    return shelf.papers.slice(Math.max(0, at - 3), at + 4).filter(p => p.id !== doc.id);
  }
  const distance = (p: Card) => Math.abs(Date.parse(doc.date!) - Date.parse(p.date!));
  return papers.filter(p => p.date && distance(p) < 75 * 86400000)
    .sort((a, b) => distance(a) - distance(b)).slice(0, 5).sort((a, b) => b.date!.localeCompare(a.date!));
}

export function PaperView({ doc, papers, wide, passage, close, open, showLink, decisions, arrange, batch, reread, inventory, digitalActions }: {
  doc: Paper; papers: Card[]; wide: boolean; passage?: Hit['passages'][number]; close: () => void;
  reread: ComponentChildren;
  digitalActions: ComponentChildren;
  /** Bills and receipts can be sent there. */
  inventory: boolean;
  open: Open; showLink: ShowLink; decisions: Decisions;
  arrange: (action: Action) => void; batch?: { ids: string[]; scan: boolean };
}) {
  const { hide, match } = useRedaction();
  const box = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const placed = useRef<number | undefined>(undefined);
  const [edition, setEdition] = useState(0);
  const [digital, setDigital] = useState(!!doc.digital);
  useLayoutEffect(() => { if (passage && doc.digital) setDigital(true); }, [passage]);
  const other = useServer(queries.paper(digital ? doc.digital : undefined));
  const source = digital ? other.data : doc;
  const [at, setAt] = useState(passage?.page ?? 1);
  const [viewing, setViewing] = useState<number>();
  const { active: editing, toggle, escape } = useFieldEditor<'title' | 'summary'>(doc, decisions);
  useLayoutEffect(() => { if (!wide) box.current!.focus({ preventScroll: true }); }, []);
  const current = source?.editions?.[edition] ?? source;
  const hit = !edition && (!doc.digital || digital) ? passage : undefined;
  const pages = current?.pages ?? 0;
  const ready = edition ? pages : source?.ready ?? 0;
  const sizes = useServer(queries.sizes(current?.id ?? '', ready, pages === 1)).data;
  const beside = useMemo(() => related(doc, papers), [doc, papers]);
  function step() {
    const first = strip.current!.children[0] as HTMLElement;
    const next = strip.current!.children[1] as HTMLElement;
    return next ? next.offsetLeft - first.offsetLeft : 1;
  }
  function go(page: number) {
    const node = strip.current!;
    node.scrollLeft = (page - 1) * step();
    placed.current = node.scrollLeft;
    setAt(page);
  }
  function focusPage(page: number) {
    go(page);
    (strip.current!.children[page - 1] as HTMLElement | undefined)?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    box.current!.scrollTop = 0;
    go(hit?.page ?? 1);
  }, [current?.id, hit, wide]);
  const titled = 'mt-1 mb-2 text-2xl desk:mt-0 desk:mr-[6rem] desk:min-h-[2.25rem] desk:pt-1';
  const unreadable = !doc.pages && !doc.digital;
  const title = unreadable ? <h1 class={titled}>{hide(doc.title)}</h1> : <h1 class={titled}><button class={editable} {...toggle('title')}>
    {hide(doc.title)}{doc.fields.title?.unsure && unsure}
  </button></h1>;
  const single = pages === 1;
  const leaves = 'leaves -mr-(--end) -ml-(--start) flex snap-x snap-proximity scroll-pr-(--end) scroll-pl-(--start) gap-3 overflow-x-auto pt-1 pr-(--end) pb-3 pl-(--start) [scrollbar-width:thin] desk:-mx-5 desk:mb-4 desk:scroll-px-5 desk:px-5' +
    (single ? ' [&_.print]:w-full! [&_.sheet]:aspect-(--ratio) [&_.sheet]:w-[calc(clamp(15.5rem,55dvh,32rem)*var(--ratio))] [&_.sheet]:max-w-full' : '');
  const marks = hit?.places;
  const amountFirst = isReceipt(doc) || doc.kind === 'Payment';
  const correction = editing && <div class={choices} key={editing} onKeyDown={escape}><Correction edit={editor(doc, editing, decisions)} /></div>;
  return <main class={look} ref={box} tabIndex={-1} aria-label={hide(doc.title, true)}>
    <div class="top mb-2 flex min-h-[2.2rem] items-center justify-between gap-1 desk:float-right desk:m-0 desk:min-h-0 desk:flex-row-reverse">
      <button class={action} aria-label="Back" onClick={close}><Icon name={wide ? 'close' : 'back'} /></button>
      {!wide && reread}
      <button class={`${action} [&>.icon]:stroke-[3.5]`} aria-label="Paper actions" disabled={decisions.busy} onClick={() => arrange('menu')}><Icon name="more" /></button>
    </div>
    {(wide || amountFirst) && title}
    {wide && reread}
    {amountFirst && <>
      {editing === 'title' && correction}
      <Price doc={doc} />
      {(doc.sender || doc.date || doc.emailed || doc.due) && <div class="bill-details mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 font-condensed text-lg leading-tight font-medium">
        {doc.sender && <span class="basis-full">{hide(doc.sender)}{doc.fields.sender?.unsure && unsure}</span>}
        {(doc.date || doc.emailed) && <span class="text-quiet">{hide(dated(doc, long))}{doc.fields.date?.unsure && unsure}</span>}
        {doc.due && <b>Due {hide(long(doc.due))}{doc.fields.due?.unsure && unsure}</b>}
      </div>}
    </>}
    {doc.digital && <div class="versions mb-2 grid grid-cols-2 gap-1 rounded-lg bg-fill p-1 *:min-h-touch *:bg-transparent *:aria-pressed:bg-ink *:aria-pressed:text-surface" role="group" aria-label="Receipt version">
      <button aria-pressed={!digital} onClick={() => setDigital(false)}><Icon name="paper" />Paper</button>
      <button aria-pressed={digital} onClick={() => setDigital(true)}><Icon name="upload" />Digital</button>
    </div>}
    {!source && (other.error ? <ErrorMessage error={other.error} retry={other.retry} /> : <span role="status">Loading digital version…</span>)}
    <div class={leaves} ref={strip} onScroll={() => {
      const node = strip.current!;
      if (node.scrollLeft === placed.current) return;
      placed.current = undefined;
      setAt(node.scrollLeft > 0 && node.scrollWidth - node.clientWidth - node.scrollLeft <= 1 ?
        pages : Math.min(pages, 1 + Math.round(node.scrollLeft / step())));
    }}>
      {current && Array.from({ length: pages }, (_, i) => <button key={`${current.id}:${i}`} class={`snap-start bg-transparent p-0 ${single ? 'min-w-0 flex-initial' : 'w-[12rem] flex-none fold:w-[19rem] desk:w-[17rem]'}`} aria-label={`Page ${i + 1}`} tabIndex={at === i + 1 ? 0 : -1}
        onKeyDown={e => {
          if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
          e.preventDefault();
          focusPage(e.key === 'Home' ? 1 : e.key === 'End' ? pages : e.key === 'ArrowLeft' ? Math.max(1, i) : Math.min(pages, i + 2));
        }} onClick={() => setViewing(i + 1)}>
        {Math.abs(at - i - 1) < 5 ? <Sheet doc={current} page={i + 1} first={at === i + 1} shape={sizes?.[i]?.ratio} unread={i >= ready} places={marks?.filter(place => place.page === i + 1)} /> : <span class="sheet" />}
      </button>)}
    </div>
    {source && !pages && <p>Could not read this file</p>}
    {pages > 6 && <div class={`mb-1 ${slider}`}>
      <input type="range" min="1" max={pages} value={at} aria-label="Page" onInput={e => go(+e.currentTarget.value)} />
      <b class="min-w-[4.6rem] flex-none text-right font-condensed text-[1.05rem] leading-none font-semibold tabular-nums">{at} / {pages}</b>
    </div>}
    {!wide && !amountFirst && title}
    {batch && !doc.digital && (batch.ids.length > 1 || batch.scan && doc.pages > 1) && <div class="just-scanned my-3 flex flex-wrap items-center gap-2">
      {batch.ids.length > 1 && <div class="parts flex basis-full gap-2 overflow-auto py-1">{batch.ids.map((id, i) => {
        const part = papers.find(p => p.id === id);
        return part && <button key={id} class="flex-none focus-visible:-outline-offset-[3px]" aria-pressed={id === doc.id} onClick={() => open(part)}>Paper {i + 1}</button>;
      })}</div>}
      {batch.scan && doc.pages > 1 && <><span class="text-quiet">{pageCount(pages)}</span>
        <button onClick={() => arrange('split')}><Icon name="split" />Split</button></>}
    </div>}
    {!doc.date && doc.thing && <ul class="rows mt-4 [:is(h1,.turn)+&]:mt-3"><Linked link={doc.thing} icon="asset" showLink={showLink} /></ul>}
    {!doc.digital && doc.editions && <div class="editions mt-3 flex flex-wrap gap-2" role="group" aria-label="Editions">{doc.editions.map((one, i) =>
      <button key={one.id} class="on-surface" aria-pressed={edition === i} onClick={() => setEdition(i)}><span>{hide(one.name)}</span></button>)}</div>}
    {doc.kind === 'Paystub' ? <Paystub doc={doc} decisions={decisions} /> : !amountFirst && <Price doc={doc} />}
    {(doc.summary || doc.fields.summary?.unsure) && <button class={`summary mb-4 ${editable} [:is(.editions,.rows)+&]:mt-4`} {...toggle('summary')}>
      <span class="block font-condensed text-base leading-normal font-semibold text-quiet">Summary</span>{hide(doc.summary)}{doc.fields.summary?.unsure && unsure}
    </button>}
    {(!amountFirst || editing !== 'title') && correction}
    <Description doc={doc} decisions={decisions} />
    {doc.kind !== 'Paystub' && <Bill doc={doc} decisions={decisions} />}
    {!unreadable ? <Facts doc={doc} decisions={decisions} /> : doc.emailed && <p class="text-quiet">{hide(dated(doc, long))}</p>}
    {digitalActions}
    {inventory && !edition && <Inventory doc={doc} busy={decisions.busy} />}
    {!edition && !!source?.chapters?.length && <><h2 class={heading}>Contents</h2><ul class="rows">{source.chapters.map(({ name, page }) =>
      <li key={name}><button class="row" onClick={() => { go(page); box.current!.scrollTop = 0; }}>
        <span class="row-main">{hide(name)}</span><b class="flex-none font-condensed tabular-nums">{page}</b>
      </button></li>)}</ul></>}
    <h2 class={heading}>Original{match && <small> · Not redacted</small>}</h2>
    <ul class="rows">
      {doc.original && <Linked link={doc.original} icon="bin" showLink={showLink} />}
      {doc.date && doc.thing && <Linked link={doc.thing} icon="asset" showLink={showLink} />}
      {source?.sources?.length ? source.sources.map(source =>
        <li key={source.id}><a class="row" href={api.original(source.id)} download><Icon name="drop" /><span>{hide(source.name)}</span></a></li>) :
        current && <li><a class="row" href={api.original(current.id)} download><Icon name="drop" />Download original</a></li>}
    </ul>
    {doc.through && <p class={`mt-2 ${path}`}>Added by {hide(doc.through)}</p>}
    {beside.some(p => p.id !== doc.id) && <><h2 class={heading}>{doc.date ? 'Around that time' : 'Beside it'}</h2>
      <ul class="rows">{beside.map(p => <li key={p.id}>
        <button class="row aria-[current]:bg-fill aria-[current]:shadow-[inset_4px_0_var(--label)] [&>.sheet]:w-[2.4rem] [&>.sheet]:flex-none" aria-current={p.id === doc.id ? 'true' : undefined} onClick={() => open(p)}>
          {doc.date && p.date ? <b class="w-[3.4rem] flex-none font-condensed">{hide(short(p.date))}</b> : <Sheet doc={p} cover={p} />}
          <span class="row-main"><span class="row-title one">{hide(p.title)}</span>
            {!doc.date && <small>{p.date ? hide(long(p.date)) : pageCount(p.pages)}</small>}</span>
        </button>
      </li>)}</ul></>}
    {viewing && current && source && <Viewer key={current.id} doc={edition ? current : source} ready={ready} start={viewing} places={marks} close={page => {
      setViewing(undefined);
      if (page) queueMicrotask(() => { if (strip.current) focusPage(page); });
    }} />}
  </main>;
}
