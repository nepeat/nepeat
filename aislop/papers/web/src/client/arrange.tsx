import { ConfirmButton } from '@aislop/frontend/confirm-button';
import { useMutation } from '@aislop/frontend/query';
import { useRedaction } from './cover.js';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Arrange, Arranged, Card, Catalog, Deleted, Paper, Revision, SourcePage } from '../shared/types.js';
import { api } from './api.js';
import { messageOf } from './hooks.js';
import { Icon } from './icons.js';
import { Sheet } from './pages.js';
import { long, pageCount } from './rules.js';
import { client, queries, refresh, useServer } from './server.js';
import { Dialog, ErrorMessage, LetterBreak, scroll, small, still } from './ui.js';
import { Viewer } from './viewer.js';

export type Action = 'menu' | 'split' | 'join' | 'deleted';
type Submit = (action: Arrange) => void;
type Controls = { submit: Submit; busy: boolean };

const foot = 'flex flex-wrap items-center gap-3';
const submits = 'main min-h-12 flex-1';
const keeps = 'flex w-full items-center justify-between gap-2 text-sm short:w-auto short:flex-1';
const select = 'rounded-md border border-line bg-surface py-2 pr-8 pl-2 font-condensed text-base font-semibold text-ink';
/** The papers that are joined, by their letter. */
const pair = 'join-pair grid grid-cols-1 gap-2';
const one = 'flex items-center gap-3';
const letter = 'grid size-6 flex-none place-content-center rounded-sm bg-ink font-condensed text-base leading-tight font-bold text-surface';
const choice = 'row min-h-[3.25rem] font-condensed text-lg font-semibold [&>.icon]:w-4';
const change = `${choice} [&>.icon]:text-quiet`;

function revision({ id, revision }: Revision) {
  return { id, revision };
}

function Preview({ doc, page, width }: { doc: Card; page: number; width: string }) {
  const { hide } = useRedaction();
  const [show, set] = useState(false);
  return <>
    <button class={`plain min-h-0 flex-none rounded-sm focus-visible:outline-offset-2! ${width}`} aria-label={`View ${hide(doc.title, true)}, page ${page}`} onClick={() => set(true)}>
      <Sheet doc={doc} page={page} />
    </button>
    {show && <Viewer doc={doc} start={page} close={() => set(false)} />}
  </>;
}

function Split({ doc, submit, busy }: Controls & { doc: Paper }) {
  const { hide } = useRedaction();
  const [starts, setStarts] = useState<number[]>([]);
  const [keep, setKeep] = useState(1);
  const unplaced = [...Object.values(doc.fields), ...doc.lines?.map(line => line.amount) ?? []]
    .some(value => value.corrected && !value.place);
  function mark(n: number) {
    setStarts(starts.includes(n) ? starts.filter(p => p !== n) : [...starts, n].sort((a, b) => a - b));
    setKeep(1);
  }
  const parts = [1, ...starts];
  return <>
    <div class={scroll}>
      <h3>{hide(doc.title)}</h3>
      <ol class="rows mt-3 [&>li+li]:border-0">{Array.from({ length: doc.pages }, (_, i) => {
        const n = i + 1;
        const number = parts.indexOf(n) + 1;
        return <li key={n}>
          {n > 1 && <LetterBreak label={`Start a paper at page ${n}`} pressed={number > 0} toggle={() => mark(n)}>
            {number ? `Paper ${number}` : 'Start a paper here'}
          </LetterBreak>}
          <div class="row gap-5 px-4 py-3 font-condensed text-lg leading-tight font-semibold"><Preview doc={doc} page={n} width="w-[clamp(4rem,15dvh,7.5rem)]" /><span>Page {n}</span></div>
        </li>;
      })}</ol>
    </div>
    <footer class={foot}>
      {(unplaced || doc.description) && starts.length > 0 && <label class={keeps}>
        {doc.description ? unplaced ? 'Description and corrections without a page' : 'Description' : 'Corrections without a page'}
        <select class={select} value={keep} onChange={e => setKeep(Number(e.currentTarget.value))}>
          {parts.map((start, i) => <option key={start} value={i + 1}>Paper {i + 1}</option>)}
        </select>
      </label>}
      <button class={submits} disabled={busy || !starts.length}
        onClick={() => submit({ action: 'split', paper: revision(doc), starts, keep })}>
        <Icon name="split" />{starts.length ? `Split into ${parts.length} papers` : 'Split'}
      </button>
    </footer>
  </>;
}

const pagesOf = (doc: Paper) => Array.from({ length: doc.pages }, (_, i) => ({ id: doc.id, page: i + 1 }));

function Order({ a, b, change, submit, busy }: Controls & { a: Paper; b: Paper; change: () => void }) {
  const { hide } = useRedaction();
  const [order, setOrder] = useState<SourcePage[]>(() => [...pagesOf(a), ...pagesOf(b)]);
  const [primary, setPrimary] = useState(a.id);
  const conflict = Object.entries(a.fields).some(([key, first]) => {
    const second = b.fields[key as keyof Paper['fields']];
    return first.corrected && second?.corrected && first.value !== second.value;
  });
  const list = useRef<HTMLOListElement>(null);
  function move(from: number, to: number) {
    const next = [...order];
    next.splice(to, 0, ...next.splice(from, 1));
    setOrder(next);
    requestAnimationFrame(() => list.current?.children[to]?.scrollIntoView({ block: 'nearest' }));
  }
  const switched = order[0]!.id === b.id;
  return <>
    <div class={pair}>
      <div class={one}><b class={letter}>A</b><span class="truncate">{hide(a.title)}</span></div>
      <div class={one}><b class={letter}>B</b><span class="truncate">{hide(b.title)}</span><button class="plain ml-auto min-h-touch desk:min-h-8" onClick={change}>Change</button></div>
    </div>
    <div class={scroll}>
      <div class="mb-2 flex items-center justify-between gap-3"><h3>Page order</h3>
        <button onClick={() => setOrder(switched ? [...pagesOf(a), ...pagesOf(b)] : [...pagesOf(b), ...pagesOf(a)])}>
          <Icon name="swap" />{switched ? 'A first' : 'B first'}
        </button>
      </div>
      <ol ref={list} class="rows order">{order.map(({ id, page }, i) => {
        const doc = id === a.id ? a : b;
        const source = `${id === a.id ? 'A' : 'B'} · Page ${page}`;
        return <li class="row gap-2 px-3 py-2" key={`${id}:${page}`}>
          <small class="min-w-4 text-center tabular-nums">{i + 1}</small><Preview doc={doc} page={page} width="w-[3.4rem]" /><span class="row-main font-condensed text-lg leading-tight font-semibold">{source}</span>
          <button class={small} disabled={!i} aria-label={`Move ${source} up`} onClick={() => move(i, i - 1)}><Icon name="up" /></button>
          <button class={small} disabled={i === order.length - 1} aria-label={`Move ${source} down`} onClick={() => move(i, i + 1)}><Icon name="down" /></button>
        </li>;
      })}</ol>
    </div>
    <footer class={foot}>
      {conflict && <label class={keeps}>Conflicting corrections
        <select class={select} value={primary} onChange={e => setPrimary(e.currentTarget.value)}>
          <option value={a.id}>Use A</option><option value={b.id}>Use B</option>
        </select>
      </label>}
      <button class={submits} disabled={busy} onClick={() => submit({
        action: 'join', papers: primary === a.id ? [revision(a), revision(b)] : [revision(b), revision(a)], order,
      })}><Icon name="join" />Join {order.length} pages</button>
    </footer>
  </>;
}

function Join({ doc, papers, ...controls }: Controls & { doc: Paper; papers: Card[] }) {
  const [focused, focus] = useState(false);
  const { hide } = useRedaction();
  const [query, setQuery] = useState('');
  const [id, choose] = useState<string>();
  const other = useServer(queries.paper(id));
  const hits = papers.filter(p => p.id !== doc.id && !p.digital && p.pages > 0 && p.ready === p.pages &&
    [p.title, p.sender, p.number, p.maker, p.date, p.kind].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  if (other.data && !other.data.digital) return <Order a={doc} b={other.data} change={() => choose(undefined)} {...controls} />;
  return <>
    <div class={pair}><div class={one}><b class={letter}>A</b><span class="truncate">{hide(doc.title)}</span></div></div>
    <input aria-label="Find the other paper" type="search" class="focus-visible:outline-offset-1" value={focused ? query : hide(query, true)} placeholder="Find the other paper"
      onFocus={() => focus(true)} onBlur={() => focus(false)} onInput={e => setQuery(e.currentTarget.value)} />
    {other.error && <p role="alert">{hide(other.error)}</p>}
    {other.data?.digital && <p role="alert">Remove the digital version before joining pages.</p>}
    <div class={scroll}>
      {!hits.length && <p>No matching papers</p>}
      <ul class="rows match [&_.sheet]:w-12 [&_.sheet]:flex-none">{hits.map(p => <li key={p.id}>
        <button class="row" onClick={() => choose(p.id)} disabled={!!id && !other.error && !other.data}>
          <Sheet doc={p} cover={p} />
          <span class="row-main"><span class="row-title">{hide(p.title)}</span><small>{hide([p.date && long(p.date), pageCount(p.pages)].filter(Boolean).join(' · '))}</small></span>
          <Icon name="chevron" />
        </button>
      </li>)}</ul>
    </div>
  </>;
}

function Retention({ catalog }: { catalog: Catalog }) {
  return <p id="retention" class="text-sm text-quiet">
    <strong class="text-ink">{catalog.purgeEnabled ? 'Papers are permanently deleted after 30 days.' : 'Permanent deletion after 30 days is paused.'}</strong>{' '}
    Originals used by other papers and copies sent to Inventory are kept.
  </p>;
}

const perPage = 50;
const count = (n: number, noun: string) => `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`;

function Trash({ submit, busy, catalog }: Controls & { catalog: Catalog }) {
  const { hide } = useRedaction();
  const { data, error, retry } = useServer(queries.deleted);
  const progress = useServer(queries.removals);
  const queue = progress.data;
  const pending = !!queue?.pending;
  const wasPending = useRef(pending);
  useEffect(() => {
    if (wasPending.current && !pending) refresh(true);
    wasPending.current = pending;
  }, [pending]);
  const remove = useMutation({
    mutationFn: api.remove,
    async onSuccess(result) {
      await client.cancelQueries(queries.removals);
      client.setQueryData(queries.removals.queryKey, result);
      if (!result.pending) void client.invalidateQueries(queries.deleted);
    },
    onError: () => refresh(),
  }, client);
  const snapshot = useMemo(() => {
    const papers = data?.map(revision) ?? [];
    return { papers, key: JSON.stringify(papers) };
  }, [data]);
  const list = useRef<HTMLDivElement>(null);
  const [current, setPage] = useState(0);
  useEffect(() => {
    if (remove.error && list.current) list.current.scrollTop = 0;
  }, [remove.error]);
  if (!data) return error ? <ErrorMessage error={error} retry={retry} /> : <p role="status">Loading…</p>;
  const page = Math.min(current, Math.max(0, Math.ceil(data.length / perPage) - 1));
  const first = page * perPage;
  const visible = data.slice(first, first + perPage);
  const failed = new Set(queue?.failed);
  const disabled = busy || remove.isPending;
  const problem = error || progress.error;
  function turn(by: number) {
    setPage(page + by);
    list.current!.scrollTop = 0;
  }
  function status(item: Deleted) {
    if (!catalog.purgeEnabled) return `Deleted ${long(item.deleted)}`;
    return item.expires <= catalog.today ? 'Removal pending' : `Removal due ${long(item.expires)}`;
  }
  return <>
    <div ref={list} class={`${scroll} grid auto-rows-max gap-3`}>
      <Retention catalog={catalog} />
      {problem && <p role="alert">{hide(problem)} <button onClick={() => refresh()}>Try again</button></p>}
      {remove.error && <p role="alert">{hide(messageOf(remove.error))}</p>}
      {queue && pending && <p role="status">{count(queue.pending, 'paper')} queued for deletion</p>}
      {queue && queue.files > 0 && <p role={queue.fileError ? 'alert' : 'status'}>
        {count(queue.files, 'file')} pending deletion{queue.fileError && ' · Retrying automatically'}
      </p>}
      {failed.size > 0 && <p role="alert">Could not delete {count(failed.size, 'paper')}</p>}
      {catalog.purgeEnabled && data.length > 0 && <>
        <p class="text-sm text-quiet">Backup copies may last about 32 more days.</p>
        <ConfirmButton key={snapshot.key} class="text-bad" question={`Permanently delete ${count(data.length, 'paper')}?`}
          disabled={disabled} onClick={() => remove.mutate(snapshot.papers)}>Delete all</ConfirmButton>
      </>}
      {!data.length ? <p>No deleted papers</p> : <ul class="rows">{visible.map(item =>
        <li class={catalog.purgeEnabled ? 'grid gap-2 p-3' : 'row'} key={item.id}>
          <div class="row-main"><span class="row-title">{hide(item.title)}</span>
            <small class="text-balance">{pageCount(item.pages)} · {status(item)}</small>
            {failed.has(item.id) && <small class="block text-bad">Deletion failed</small>}
          </div>
          <div class="grid grid-flow-col gap-2">
            <button disabled={busy} onClick={() => submit({ action: 'restore', paper: revision(item) })}>Restore</button>
            {catalog.purgeEnabled && <ConfirmButton key={item.revision} class="text-bad" question="Delete permanently?"
              disabled={disabled} onClick={() => remove.mutate([revision(item)])}>Delete now</ConfirmButton>}
          </div>
        </li>)}</ul>}
    </div>
    {data.length > perPage && <footer class="flex items-center justify-between gap-2">
      <button disabled={!first} onClick={() => turn(-1)}>Previous</button>
      <small class="text-center tabular-nums">{first + 1}–{first + visible.length} of {data.length}</small>
      <button disabled={first + perPage >= data.length} onClick={() => turn(1)}>Next</button>
    </footer>}
  </>;
}

const names = { menu: 'Paper', split: 'Split', join: 'Join', deleted: 'Deleted' };
export function ArrangeDialog({ start, doc, reparse, catalog, close, done, failed, error }: {
  start: Action; doc?: Paper; reparse: { start?: () => void; left: number }; catalog: Catalog; close: () => void; done: (change: Arrange, result: Arranged) => void;
  failed: (err: unknown) => void; error?: string;
}) {
  const { papers } = catalog;
  const { hide } = useRedaction();
  const [action, set] = useState(start);
  const [busy, setBusy] = useState(false);
  const controls: Controls = {
    busy,
    async submit(change) {
      if (busy) return;
      setBusy(true);
      try {
        done(change, await api.arrange(change));
      } catch (err) {
        failed(err);
        setBusy(false);
      }
    },
  };
  return <Dialog title={names[action]} look={`arrange ${still} [&>.dialog-head>h2]:text-[1.4rem] [&_[role=alert]]:text-bad`} close={() => { if (!busy) close(); }}>
    {error && <p role="alert">{hide(error)}</p>}
    {doc && action === 'menu' && <div class={scroll}><ul class="rows">
      {!doc.digital && doc.pages > 1 && <li><button class={change} disabled={busy || doc.ready !== doc.pages} onClick={() => set('split')}><Icon name="split" />Split</button></li>}
      {!doc.digital && doc.pages > 0 && papers.length > 1 && <li><button class={change} disabled={busy || doc.ready !== doc.pages} onClick={() => set('join')}><Icon name="join" />Join</button></li>}
      {doc.pages > 0 && <li class="grid px-1"><ConfirmButton key={doc.id} question="Reparse?" class={`${change} px-[0.65rem]`} disabled={busy || !reparse.start} onClick={() => { reparse.start!(); close(); }}>
        <Icon name="again" />Reparse<small class="ml-auto text-base text-quiet">{reparse.left ? '1 try' : 'No tries left'}</small>
      </ConfirmButton></li>}
      <li>
        <button class={`${choice} text-bad [&>.icon]:text-bad!`} aria-describedby="retention" disabled={busy} onClick={() => controls.submit({ action: 'delete', paper: revision(doc) })}><Icon name="delete" />Delete</button>
        <div class="px-[0.9rem] pb-3"><Retention catalog={catalog} /></div>
      </li>
    </ul></div>}
    {doc && !doc.digital && action === 'split' && <Split doc={doc} {...controls} />}
    {doc && !doc.digital && action === 'join' && <Join doc={doc} papers={papers} {...controls} />}
    {action === 'deleted' && <Trash catalog={catalog} {...controls} />}
  </Dialog>;
}
