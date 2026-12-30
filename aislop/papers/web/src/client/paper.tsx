import { useRedaction } from './cover.js';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Card, Field, Hit, Link, Paper } from '../shared/types.js';
import { api } from './api.js';
import type { Action } from './arrange.js';
import { sorted } from './asking.js';
import { Bill, Price } from './bill.js';
import { Answers, Correction, editor, type Decisions } from './decisions.js';
import { Description } from './description.js';
import { Icon } from './icons.js';
import { Sheet } from './pages.js';
import { Paystub } from './paystub.js';
import { label, long, pageCount, shelves, short, shown } from './rules.js';
import { queries, useServer } from './server.js';
import type { Open, ShowLink } from './ui.js';
import { Viewer } from './viewer.js';

function Facts({ doc, decisions }: { doc: Paper; decisions: Decisions }) {
  const { hide } = useRedaction();
  const [active, setActive] = useState<Field>();
  const fields: Field[] = ['sender', 'recipient', 'message', 'tracking', 'event', 'date', 'kind', 'maker', 'model', 'due', 'ends'];
  if (doc.kind !== 'Paystub') fields.push('gross', 'amount');
  return <>
    <dl class="facts">{fields.map(field => {
      const value = doc.fields[field];
      const writable = doc.kind === 'Postcard' && ['sender', 'recipient', 'message'].includes(field);
      if ((!value?.value && !value?.unsure && !writable && field !== 'kind') || (field === 'amount' && doc.lines?.length)) return null;
      return <div key={field} class={active === field ? 'open' : ''}>
        <dt>{label(field)}</dt>
        <dd><button class="value" aria-expanded={active === field} onClick={() => setActive(active === field ? undefined : field)}>
          <span>{value?.value ? hide(shown(field, value.value)) : value?.unsure ? 'Unknown' : field === 'kind' ? hide(doc.kind) : 'Add'}</span>
          {value?.unsure && <b class="unsure">?</b>}<Icon name="edit" />
        </button></dd>
        {active === field && <dd class="choices">{value?.value || value?.unsure
          ? <Correction edit={editor(doc, field, decisions)} />
          : <Answers edit={editor(doc, field, decisions)} write />}</dd>}
      </div>;
    })}</dl>
    {!doc.date && !doc.fields.date?.unsure && (active === 'date' ?
      <Answers edit={editor(doc, 'date', decisions)} write /> :
      <div class="answers dating"><button class="outlined" onClick={() => setActive('date')}><Icon name="add" />Date</button></div>)}
  </>;
}

function Linked({ link, icon, showLink }: { link: Link; icon: 'asset' | 'bin'; showLink: ShowLink }) {
  const { hide } = useRedaction();
  return <li><button class="row" onClick={() => showLink(link)}><Icon name={icon} />
    <span class="row-main"><span class="row-title">{hide(link.name)} <span class="name-tag">{hide(link.tag)}</span></span>
      <span class="path">{hide([...link.path, link.model].filter(Boolean).join(' › '))}</span></span>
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

export function PaperView({ doc, papers, wide, passage, close, open, showLink, decisions, arrange, batch, reread }: {
  doc: Paper; papers: Card[]; wide: boolean; passage?: Hit['passages'][number]; close: () => void;
  reread: ComponentChildren;
  open: Open; showLink: ShowLink; decisions: Decisions;
  arrange: (action: Action) => void; batch?: { ids: string[]; scan: boolean };
}) {
  const { hide, match } = useRedaction();
  const box = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [edition, setEdition] = useState(0);
  const [at, setAt] = useState(passage?.page ?? 1);
  const [viewing, setViewing] = useState<number>();
  const [editing, setEditing] = useState<'title' | 'summary'>();
  useLayoutEffect(() => setEditing(undefined), [decisions.done]);
  useLayoutEffect(() => { if (!wide) box.current!.focus({ preventScroll: true }); }, []);
  const current = doc.editions?.[edition] ?? doc;
  const pages = current.pages;
  const ready = edition ? pages : doc.ready;
  const sizes = useServer(queries.sizes(current.id, ready, pages === 1)).data;
  const beside = useMemo(() => related(doc, papers), [doc, papers]);
  function step() {
    const first = strip.current!.children[0] as HTMLElement;
    const next = strip.current!.children[1] as HTMLElement;
    return next ? next.offsetLeft - first.offsetLeft : 1;
  }
  function go(page: number) {
    strip.current!.scrollLeft = (page - 1) * step();
    setAt(page);
  }
  useLayoutEffect(() => {
    box.current!.scrollTop = 0;
    go(edition ? 1 : passage?.page ?? 1);
  }, [edition, passage, wide]);
  const title = pages === 0 ? <h1>{hide(doc.title)}</h1> : <h1><button class="plain heading" onClick={() => setEditing(editing === 'title' ? undefined : 'title')}>
    {hide(doc.title)}{doc.fields.title?.unsure && <b class="unsure">?</b>}
  </button></h1>;
  const marks = !edition ? passage?.places : undefined;
  return <main class={`paper${doc.date ? '' : ' book'}`} ref={box} tabIndex={-1} aria-label={hide(doc.title, true)}>
    <div class="top">
      <button aria-label="Back" onClick={close}><Icon name={wide ? 'close' : 'back'} /></button>
      {!wide && reread}
      <button class="more" aria-label="Paper actions" disabled={decisions.busy} onClick={() => arrange('menu')}><Icon name="more" /></button>
    </div>
    {wide && <>{title}{reread}</>}
    <div class={`leaves${pages === 1 ? ' single' : ''}`} ref={strip} onScroll={() => {
      const node = strip.current!;
      setAt(node.scrollLeft > 0 && node.scrollWidth - node.clientWidth - node.scrollLeft <= 1 ?
        pages : Math.min(pages, 1 + Math.round(node.scrollLeft / step())));
    }}>
      {Array.from({ length: pages }, (_, i) => <button key={`${current.id}:${i}`} aria-label={`Page ${i + 1}`} onClick={() => setViewing(i + 1)}>
        {Math.abs(at - i - 1) < 5 ? <Sheet doc={current} page={i + 1} shape={sizes?.[i]?.ratio} unread={i >= ready} places={marks?.filter(place => place.page === i + 1)} /> : <span class="sheet" />}
      </button>)}
    </div>
    {pages > 6 && <div class="turn">
      <input type="range" min="1" max={pages} value={at} aria-label="Page" onInput={e => go(+e.currentTarget.value)} />
      <b>{at} / {pages}</b>
    </div>}
    {!wide && title}
    {batch && (batch.ids.length > 1 || batch.scan && doc.pages > 1) && <div class="just-scanned">
      {batch.ids.length > 1 && <div class="parts">{batch.ids.map((id, i) => {
        const part = papers.find(p => p.id === id);
        return part && <button key={id} aria-pressed={id === doc.id} onClick={() => open(part)}>Paper {i + 1}</button>;
      })}</div>}
      {batch.scan && doc.pages > 1 && <><span>{pageCount(pages)}</span>
        <button onClick={() => arrange('split')}><Icon name="split" />Split</button></>}
    </div>}
    {!doc.date && doc.thing && <ul class="rows"><Linked link={doc.thing} icon="asset" showLink={showLink} /></ul>}
    {doc.editions && <div class="editions" role="group" aria-label="Editions">{doc.editions.map((one, i) =>
      <button key={one.id} class="on-surface" aria-pressed={edition === i} onClick={() => setEdition(i)}><span>{hide(one.name)}</span></button>)}</div>}
    {doc.kind === 'Paystub' ? <Paystub key={`pay:${decisions.done}`} doc={doc} decisions={decisions} /> : <Price doc={doc} />}
    {(doc.summary || doc.fields.summary?.unsure) && <button class="plain summary" onClick={() => setEditing(editing === 'summary' ? undefined : 'summary')}>
      <span>Summary</span>{hide(doc.summary)}{doc.fields.summary?.unsure && <b class="unsure">?</b>}
    </button>}
    {editing && <div class="choices" key={editing}><Correction edit={editor(doc, editing, decisions)} /></div>}
    <Description doc={doc} decisions={decisions} />
    {doc.kind !== 'Paystub' && <Bill key={`bill:${decisions.done}`} doc={doc} decisions={decisions} />}
    {pages === 0 ? <p>Could not read this file</p> : <Facts key={decisions.done} doc={doc} decisions={decisions} />}
    {!edition && !!doc.chapters?.length && <><h2>Contents</h2><ul class="rows">{doc.chapters.map(({ name, page }) =>
      <li key={name}><button class="row" onClick={() => { go(page); box.current!.scrollTop = 0; }}>
        <span class="row-main">{hide(name)}</span><b class="start">{page}</b>
      </button></li>)}</ul></>}
    <h2>Original{match && <small> · Not redacted</small>}</h2>
    <ul class="rows">
      {doc.original && <Linked link={doc.original} icon="bin" showLink={showLink} />}
      {doc.date && doc.thing && <Linked link={doc.thing} icon="asset" showLink={showLink} />}
      {doc.sources?.length ? doc.sources.map(source =>
        <li key={source.id}><a class="row" href={api.original(source.id)} download><Icon name="drop" /><span>{hide(source.name)}</span></a></li>) :
        <li><a class="row" href={api.original(current.id)} download><Icon name="drop" />Download original</a></li>}
    </ul>
    {doc.through && <p class="path through">Added by {hide(doc.through)}</p>}
    {beside.some(p => p.id !== doc.id) && <><h2>{doc.date ? 'Around that time' : 'Beside it'}</h2>
      <ul class="rows">{beside.map(p => <li key={p.id}>
        <button class="row" aria-current={p.id === doc.id ? 'true' : undefined} onClick={() => open(p)}>
          {doc.date && p.date ? <b>{hide(short(p.date))}</b> : <Sheet doc={p} cover={p} />}
          <span class="row-main"><span class="row-title one">{hide(p.title)}</span>
            {!doc.date && <small>{p.date ? hide(long(p.date)) : pageCount(p.pages)}</small>}</span>
        </button>
      </li>)}</ul></>}
    {viewing && <Viewer doc={edition ? current : doc} ready={ready} start={viewing} places={marks} close={() => setViewing(undefined)} />}
  </main>;
}
