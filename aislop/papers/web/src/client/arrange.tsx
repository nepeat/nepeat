import { useRef, useState } from 'preact/hooks';
import type { Arrange, Arranged, Card, Deleted, Paper, Revision, SourcePage } from '../shared/types.js';
import { api } from './api.js';
import { messageOf, useLoad } from './hooks.js';
import { Icon } from './icons.js';
import { Sheet, Viewer } from './pages.js';
import { long, pageCount } from './rules.js';
import { Dialog, ErrorMessage } from './ui.js';

export type Action = 'menu' | 'split' | 'join' | 'delete' | 'deleted';
type Submit = (action: Arrange) => void;
type Controls = { submit: Submit; busy: boolean };

function revision({ id, revision }: Revision) {
  return { id, revision };
}

function Preview({ doc, page }: { doc: Card; page: number }) {
  const [show, set] = useState(false);
  return <>
    <button class="plain preview-page" aria-label={`View ${doc.title}, page ${page}`} onClick={() => set(true)}>
      <Sheet doc={doc} page={page} />
    </button>
    {show && <Viewer doc={doc} start={page} close={() => set(false)} />}
  </>;
}

function Split({ doc, submit, busy }: Controls & { doc: Paper }) {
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
    <div class="scroll">
      <h3>{doc.title}</h3>
      <ol class="cut-pages">{Array.from({ length: doc.pages }, (_, i) => {
        const n = i + 1;
        const number = parts.filter(start => start <= n).length;
        const first = starts.includes(n);
        return <li key={n} class={first ? 'cut' : ''}>
          <Preview doc={doc} page={n} />
          <span class="page-label">Page {n}<b>{`Paper ${number}`}</b></span>
          {n === 1 ? <span class="first-page">First page</span> :
            <button aria-label={`Start a paper at page ${n}`} aria-pressed={first} onClick={() => mark(n)}>
              <Icon name={first ? 'check' : 'split'} />{first ? 'Starts here' : 'Start here'}
            </button>}
        </li>;
      })}</ol>
    </div>
    <footer>
      {unplaced && starts.length > 0 && <label class="keep">Corrections without a page
        <select value={keep} onChange={e => setKeep(Number(e.currentTarget.value))}>
          {parts.map((start, i) => <option key={start} value={i + 1}>Paper {i + 1}</option>)}
        </select>
      </label>}
      <button class="main" disabled={busy || !starts.length}
        onClick={() => submit({ action: 'split', paper: revision(doc), starts, keep })}>
        <Icon name="split" />{starts.length ? `Split into ${parts.length} papers` : 'Split'}
      </button>
    </footer>
  </>;
}

const pagesOf = (doc: Paper) => Array.from({ length: doc.pages }, (_, i) => ({ id: doc.id, page: i + 1 }));

function Order({ a, b, change, submit, busy }: Controls & { a: Paper; b: Paper; change: () => void }) {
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
    <div class="join-pair">
      <div><b>A</b><span>{a.title}</span></div>
      <div><b>B</b><span>{b.title}</span><button class="plain" onClick={change}>Change</button></div>
    </div>
    <div class="scroll">
      <div class="order-head"><h3>Page order</h3>
        <button onClick={() => setOrder(switched ? [...pagesOf(a), ...pagesOf(b)] : [...pagesOf(b), ...pagesOf(a)])}>
          <Icon name="swap" />{switched ? 'A first' : 'B first'}
        </button>
      </div>
      <ol ref={list} class="rows order">{order.map(({ id, page }, i) => {
        const doc = id === a.id ? a : b;
        const source = `${id === a.id ? 'A' : 'B'} · Page ${page}`;
        return <li class="row" key={`${id}:${page}`}>
          <small>{i + 1}</small><Preview doc={doc} page={page} /><span class="row-main">{source}</span>
          <button disabled={!i} aria-label={`Move ${source} up`} onClick={() => move(i, i - 1)}><Icon name="up" /></button>
          <button disabled={i === order.length - 1} aria-label={`Move ${source} down`} onClick={() => move(i, i + 1)}><Icon name="down" /></button>
        </li>;
      })}</ol>
    </div>
    <footer>
      {conflict && <label class="keep">Conflicting corrections
        <select value={primary} onChange={e => setPrimary(e.currentTarget.value)}>
          <option value={a.id}>Use A</option><option value={b.id}>Use B</option>
        </select>
      </label>}
      <button class="main" disabled={busy} onClick={() => submit({
        action: 'join', papers: primary === a.id ? [revision(a), revision(b)] : [revision(b), revision(a)], order,
      })}><Icon name="join" />Join {order.length} pages</button>
    </footer>
  </>;
}

function Join({ doc, papers, ...controls }: Controls & { doc: Paper; papers: Card[] }) {
  const [query, setQuery] = useState('');
  const [id, choose] = useState<string>();
  const other = useLoad(id, 0, api.detail);
  const hits = papers.filter(p => p.id !== doc.id && p.pages > 0 && p.ready === p.pages &&
    [p.title, p.sender, p.maker, p.date, p.kind].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  if (other?.data) return <Order a={doc} b={other.data} change={() => choose(undefined)} {...controls} />;
  return <>
    <div class="join-pair"><div><b>A</b><span>{doc.title}</span></div></div>
    <input aria-label="Find the other paper" type="search" value={query} placeholder="Find the other paper" onInput={e => setQuery(e.currentTarget.value)} />
    {other?.error && <p role="alert">{other.error}</p>}
    <div class="scroll">
      {!hits.length && <p>No matching papers</p>}
      <ul class="rows match">{hits.map(p => <li key={p.id}>
        <button class="row" onClick={() => choose(p.id)} disabled={!!id && !other}>
          <Sheet doc={p} cover={p} />
          <span class="row-main"><span class="row-title">{p.title}</span><small>{[p.date && long(p.date), pageCount(p.pages)].filter(Boolean).join(' · ')}</small></span>
          <Icon name="chevron" />
        </button>
      </li>)}</ul>
    </div>
  </>;
}

function Trash({ submit, busy }: Controls) {
  const [version, set] = useState(0);
  const data = useLoad('deleted', version, api.deleted);
  if (!data) return <p role="status">Loading…</p>;
  if (!data.data) return <ErrorMessage error={data.error!} retry={() => set(version + 1)} />;
  return <div class="scroll">
    {!data.data.length ? <p>No deleted papers</p> : <ul class="rows">{data.data.map((item: Deleted) =>
      <li class="row" key={item.id}>
        <span class="row-main"><span class="row-title">{item.title}</span><small>{pageCount(item.pages)} · Restore before {long(item.expires)}</small></span>
        <button disabled={busy} onClick={() => submit({ action: 'restore', paper: revision(item) })}>Restore</button>
      </li>)}</ul>}
  </div>;
}

const names = { menu: 'Paper', split: 'Split', join: 'Join', delete: 'Delete paper?', deleted: 'Deleted' };
export function ArrangeDialog({ start, doc, papers, close, done }: {
  start: Action; doc?: Paper; papers: Card[]; close: () => void; done: (change: Arrange, result: Arranged) => void;
}) {
  const [action, set] = useState(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const controls: Controls = {
    busy,
    async submit(change) {
      if (busy) return;
      setBusy(true);
      setError('');
      try {
        done(change, await api.arrange(change));
      } catch (err) {
        setError(messageOf(err));
        setBusy(false);
      }
    },
  };
  return <Dialog title={names[action]} look={`arrange ${action}`} close={() => { if (!busy) close(); }}>
    {error && <p role="alert">{error}</p>}
    {doc && action === 'menu' && <div class="scroll"><ul class="rows">
      {doc.pages > 1 && <li><button class="row" onClick={() => set('split')}><Icon name="split" />Split</button></li>}
      {papers.length > 1 && <li><button class="row" onClick={() => set('join')}><Icon name="join" />Join</button></li>}
      <li><button class="row danger" onClick={() => set('delete')}><Icon name="delete" />Delete</button></li>
      <li><button class="row" onClick={() => set('deleted')}><Icon name="restore" />Deleted</button></li>
    </ul></div>}
    {doc && action === 'split' && <Split doc={doc} {...controls} />}
    {doc && action === 'join' && <Join doc={doc} papers={papers} {...controls} />}
    {doc && action === 'delete' && <>
      <div class="scroll"><div class="delete-paper"><Sheet doc={doc} /><h3>{doc.title}</h3></div>
        <p>You can restore this paper for 30 days.</p>
      </div>
      <footer><button disabled={busy} onClick={close}>Cancel</button>
        <button class="remove" disabled={busy} onClick={() => controls.submit({ action: 'delete', paper: revision(doc) })}>Delete</button>
      </footer>
    </>}
    {action === 'deleted' && <Trash {...controls} />}
  </Dialog>;
}
