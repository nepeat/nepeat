import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { Comparison, Line, Paper, Upload } from '../shared/types.js';
import { api } from './api.js';
import { useRedaction } from './cover.js';
import { messageOf } from './hooks.js';
import { Icon } from './icons.js';
import { Sheet } from './pages.js';
import { long, money } from './rules.js';
import { refresh } from './server.js';
import type { Draft } from './sheets.js';
import { Dialog, ErrorMessage, answers, outlined, scroll, still } from './ui.js';
import { PickFiles } from './upload.js';
import { Viewer } from './viewer.js';

export type Candidate = { digital: string; matches: string[]; replace?: string; suggested?: boolean };

export function candidates(papers: Upload['papers'], target?: Draft['digitalFor']): Candidate[] {
  return papers.flatMap<Candidate>(({ id, matches, alreadyHere }) => {
    if (alreadyHere && (!target || target.id === id)) return [];
    if (target) return [{ digital: id, matches: [target.id], replace: target.replace }];
    return matches?.length ? [{ digital: id, matches, suggested: true }] : [];
  });
}

const columns = 'grid grid-cols-[4.9rem_repeat(2,minmax(0,1fr))] gap-x-2 px-2';
const footer = `${answers} *:flex-1 *:px-2 *:leading-tight`;
const missing = <span class="font-normal text-quiet">Missing</span>;
const difference = 'different bg-label/20 shadow-[inset_3px_0_var(--warn)]';

function ComparisonRows({ result }: { result: Comparison }) {
  const { paper, digital, differences } = result;
  const { hide } = useRedaction();
  const [view, setView] = useState<Paper>();
  const both = [paper, digital];
  function row(key: string, title: string, value: (doc: Paper) => ComponentChildren) {
    const differs = differences.includes(key);
    return <div class={`${columns} border-t border-line py-2 ${differs ? difference : ''}`}>
      <dt class={`font-condensed text-base font-semibold ${differs ? 'text-warn' : 'text-quiet'}`}>
        {title}{differs && <span class="block text-sm">Check</span>}
      </dt>
      {both.map(doc => <dd key={doc.id}>{value(doc) || missing}</dd>)}
    </div>;
  }
  function line(item?: Line) {
    if (!item) return missing;
    return <><span>{hide(item.name)}{item.quantity && <> · {hide(item.quantity)}</>}</span>
      <b class="block tabular-nums">{item.amount.value ? hide(money(item.amount.value)) : missing}</b></>;
  }
  const count = Math.max(paper.lines?.length ?? 0, digital.lines?.length ?? 0);
  return <div class={`${scroll} rounded-md bg-surface text-sm leading-snug wrap-anywhere`}>
    <div class={`${columns} sticky top-0 z-1 bg-surface py-2 font-condensed text-lg font-bold`}>
      <span /> <span>Paper</span><span>Digital</span>
    </div>
    <div class={`${columns} pb-3`}>
      <span />{both.map(doc => <div key={doc.id}>
        {doc.pages > 0 && <button aria-label={`View ${doc === paper ? 'paper' : 'digital'}`} class="plain mb-2 block w-[min(100%,4.25rem)] [@media(max-height:650px)]:w-11" onClick={() => setView(doc)}>
          <Sheet doc={doc} />
        </button>}
        <span class="[@media(max-height:650px)]:line-clamp-1">{hide(doc.title)}</span>
      </div>)}
    </div>
    <dl>
      {row('number', 'Receipt number', doc => hide(doc.number))}
      {row('sender', 'Sender', doc => hide(doc.sender))}
      {row('date', 'Date', doc => doc.date && hide(long(doc.date)))}
      {row('amount', 'Total', doc => doc.amount && <b>{hide(money(doc.amount))}</b>)}
      {row('currency', 'Currency', doc => hide(doc.amount?.slice(0, 3)))}
      {row('lines', 'Items', doc => doc.lines?.length ? String(doc.lines.length) : null)}
    </dl>
    {count > 0 && <ol class="border-t border-line">{Array.from({ length: count }, (_, i) => {
      const a = paper.lines?.[i], b = digital.lines?.[i];
      const changed = differences.includes('lines') && (a?.name !== b?.name || a?.kind !== b?.kind || a?.quantity !== b?.quantity || a?.amount.value !== b?.amount.value);
      return <li key={i} class={`${columns} py-2 ${changed ? difference : 'even:bg-ground'}`}>
        <span class="font-condensed text-quiet">{i + 1}</span>
        <div>{line(a)}</div><div>{line(b)}</div>
      </li>;
    })}</ol>}
    {view && <Viewer doc={view} start={1} close={() => setView(undefined)} />}
  </div>;
}

export function Compare({ candidate, done }: { candidate: Candidate; done: (paper?: Paper) => void }) {
  const { matches, replace } = candidate;
  const [at, setAt] = useState(0);
  const [swap, setSwap] = useState(false);
  const id = swap ? candidate.digital : matches[at]!;
  const digital = swap ? matches[at]! : candidate.digital;
  const [result, setResult] = useState<Comparison>();
  const [error, setError] = useState<string>();
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(false);
  const anyway = !!result?.differences.length;
  useEffect(() => {
    let current = true;
    void api.compare(id, digital, replace).then(
      next => { if (current) setResult(next); },
      err => { if (current) setError(messageOf(err)); },
    );
    return () => { current = false; };
  }, [id, digital, attempt]);
  function again(index: number) {
    setResult(undefined);
    setError(undefined);
    setAt(index);
    retry(attempt + 1);
  }
  async function join() {
    if (!result || busy) return;
    setBusy(true);
    try {
      await api.version(id, { action: 'join', digital, replace, token: result.token, anyway });
      done(result.paper);
    } catch (err) {
      setBusy(false);
      setError(messageOf(err));
      refresh();
    }
  }
  const separate = () => { if (!busy) done(); };
  return <Dialog title={replace ? 'Replace digital version?' : 'Join versions?'} look={`compare ${still}`} close={separate}>
    {candidate.suggested && <div class="flex flex-wrap items-center justify-between gap-2">
      <button disabled={busy} onClick={() => { setSwap(!swap); again(at); }}>Swap paper and digital</button>
      {matches.length > 1 && <button disabled={busy} onClick={() => { setSwap(false); again((at + 1) % matches.length); }}>Next match ({at + 1}/{matches.length})</button>}
    </div>}
    {error ? <ErrorMessage error={error} retry={() => again(at)} /> : result ? <ComparisonRows result={result} /> : <span role="status">Comparing…</span>}
    {replace && <p class="text-sm">The previous digital version will be a separate paper.</p>}
    <footer class={footer}>
      <button disabled={busy} onClick={separate}>Keep separate</button>
      <button class="main" disabled={busy || !result || !!error} onClick={join}>{anyway ? 'Join anyway' : replace ? 'Replace' : 'Join'}</button>
    </footer>
  </Dialog>;
}

export function DigitalActions({ doc, busy, take, removed }: {
  doc: Paper; busy: boolean; take: (files: File[], digitalFor: Draft['digitalFor']) => void; removed: () => void;
}) {
  const { hide } = useRedaction();
  const [confirm, setConfirm] = useState<Paper>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  async function remove() {
    if (!confirm?.digital || saving) return;
    setSaving(true);
    try {
      await api.version(confirm.id, { action: 'remove', digital: confirm.digital, revision: confirm.revision });
      removed();
    } catch (err) {
      setError(messageOf(err));
      refresh();
    } finally {
      setSaving(false);
      setConfirm(undefined);
    }
  }
  return <div class={`digital-actions my-3 ${answers}`}>
    <PickFiles single disabled={busy || doc.ready !== doc.pages} look={outlined} receive={files => take(files, { id: doc.id, replace: doc.digital })}>
      <Icon name="upload" />{doc.digital ? 'Replace digital' : 'Upload digital'}
    </PickFiles>
    {doc.digital && <button class="plain px-2 text-quiet" disabled={busy} onClick={() => { setError(undefined); setConfirm(doc); }}>Remove digital</button>}
    {error && <span class="basis-full text-bad" role="alert">{hide(error)}</span>}
    {confirm && <Dialog title="Remove digital version?" close={() => { if (!saving) setConfirm(undefined); }}>
      <p class="mb-4">Both versions will be separate papers.</p>
      <footer class={footer}>
        <button disabled={saving} onClick={() => setConfirm(undefined)}>Cancel</button>
        <button class="main" disabled={saving} onClick={remove}>Remove</button>
      </footer>
    </Dialog>}
  </div>;
}
