import { useEffect, useState } from 'preact/hooks';
import type { Admin, AdminEnd, AdminEstimate, AdminJob } from '../shared/types.js';
import { api, Refused } from './api.js';
import { useRedaction } from './cover.js';
import { Personal } from './settings.js';
import { messageOf, useLoad } from './hooks.js';
import { Icon } from './icons.js';
import { long, monthName } from './rules.js';
import { useNotice } from './notice.js';
import { Dialog, ErrorMessage } from './ui.js';
import { panel } from '@aislop/frontend/parts';

const line = 'flex items-center justify-between gap-3 *:[button]:flex-none';
const box = `${panel} [&_small]:block`;
/** Under what stands above it, with a line between. */
const below = 'border-t border-line pt-3';
const figures = 'grid auto-cols-fr grid-flow-col gap-2';
const small = 'flex flex-wrap gap-x-3 gap-y-1 text-sm text-quiet';
/** On a phone both columns are one, in another order. */
const column = 'grid content-start gap-3 max-[40rem]:contents';
const summary = 'cursor-pointer font-condensed text-lg leading-tight font-semibold';

/** A number above what it counts. */
function Figure({ value, small, bad, title, children }: { value: string; small?: boolean; bad?: boolean; title?: string; children: string }) {
  return <span title={title} class={`font-condensed leading-tight font-medium ${bad ? 'text-bad' : 'text-quiet'}`}>
    <b class={`block leading-tight font-bold ${small ? 'text-xl' : 'text-3xl'} ${bad ? '' : 'text-ink'}`}>{value}</b>{children}
  </span>;
}

const number = (n: number) => n.toLocaleString('en-US');
const usd = (n: number) => n > 0 && n < .005 ? '<$0.01' : `$${n.toFixed(2)}`;
const when = (date: string) => new Date(date).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const age = (s: number | null) => s === null ? '—' : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` :
  s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
const countOf = (n: number, item: string) => `${number(n)} ${item}${n === 1 ? '' : 's'}`;
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const names = { retry: 'Retry', read: 'Read again', tag: 'Tag again' };
type Choice = { job: AdminJob } | { end: AdminEnd; label: string; current?: boolean };
type Choose = (choice: Choice) => void;

function Status({ data: { services, queue, failed }, choose }: { data: Admin; choose: Choose }) {
  const checks = Object.entries(services).sort((a, b) => Number(a[1]) - Number(b[1]));
  return <section class={box}>
    <h2>Services</h2>
    <ul class="flex flex-wrap gap-x-4 gap-y-2 text-base">{checks.map(([name, up]) => <li key={name} class={`flex items-center gap-1 [&_.icon]:size-5 ${up ? '[&_.icon]:text-good' : 'text-bad'}`}>
      <Icon name={up ? 'check' : 'close'} />{title(name)}<span class="sr-only">{up ? ' up' : ' down'}</span>
    </li>)}</ul>
    <h2 class={below}>Queue</h2>
    <div class={figures}>
      <Figure value={number(queue.waiting)}>Waiting</Figure>
      <Figure value={number(queue.running)}>Running</Figure>
      <Figure value={number(queue.givenUp)} bad={queue.givenUp > 0}>Given up</Figure>
      <Figure value={age(queue.oldest)}>Oldest</Figure>
    </div>
    {failed.length > 0 && <ul class={`${below} grid max-h-[14rem] gap-3 overflow-y-auto`}>{failed.map(({ id, stage, retrying }) =>
      <li key={`${stage}:${id}`} class={line}>
        <div><strong class="text-bad">{title(stage)} failed</strong><small>
          {location.protocol === 'file:' ? id : <a href={`/papers/${encodeURIComponent(id)}`}>Paper {id}</a>}
        </small></div>
        {retrying ? <small>Retrying</small> : <button onClick={() => choose({ job: { action: 'retry', id } })}>Retry</button>}
      </li>)}</ul>}
  </section>;
}

function Budget({ budget }: { budget: Admin['budget'] }) {
  const { month, used, limit, held, refused, days } = budget;
  const current = days.filter(day => day.date.startsWith(month));
  const sum = (key: 'tag' | 'search' | 'sonnet') => current.reduce((n, day) => n + day[key], 0);
  const tag = sum('tag'), search = sum('search'), sonnet = sum('sonnet');
  const earlier = used - held - tag - search - sonnet;
  const share = (n: number) => limit > 0 ? `${100 * n / limit}%` : '0%';
  return <section class={box}>
    <div class={line}><h2>Claude</h2><small>{monthName(month)} {month.slice(0, 4)} · UTC</small></div>
    <div class={used >= limit ? 'text-bad' : 'text-quiet'}>
      <b class={`font-condensed text-3xl leading-tight font-bold ${used >= limit ? '' : 'text-ink'}`}>{usd(used)}</b> of {usd(limit)}
      <div class="mt-2 flex h-2 overflow-hidden rounded-sm bg-fill"><i class={used >= limit ? 'bg-bad' : 'bg-ink'} style={{ width: share(used - held) }} /><i class={used >= limit ? 'bg-bad' : 'bg-label'} style={{ width: share(held) }} /></div>
    </div>
    <div class={figures}>
      <Figure small value={usd(tag)}>Tagging</Figure>
      <Figure small value={usd(search)}>Search</Figure>
      <Figure small value={usd(sonnet)}>Sonnet</Figure>
    </div>
    <div class={small}>
      {earlier > .000001 && <span>{usd(earlier)} earlier</span>}
      <span>{usd(held)} held</span>
      <span class={refused ? 'text-bad' : ''}>{number(refused)} refused</span>
    </div>
    {days.length > 0 && <details class={`${below} [&>:not(summary)]:mt-3`}>
      <summary class={summary}>Daily use</summary>
      {[...days].sort((a, b) => b.date.localeCompare(a.date)).map(day => <div class="grid gap-2 text-base" key={day.date}>
        <div class={line}><strong>{long(day.date)}</strong><b class="font-semibold">{usd(day.tag + day.search + day.sonnet + day.held)}</b></div>
        <div class={small}>
          <span>{usd(day.tag)} tagging</span><span>{usd(day.search)} search</span><span>{usd(day.sonnet)} Sonnet</span>
          <span>{usd(day.held)} held</span><span>{number(day.refused)} refused</span>
        </div>
      </div>)}
    </details>}
  </section>;
}

function Counts({ label, counts }: { label: string; counts: Record<string, number> }) {
  const { hide } = useRedaction();
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  return <details class={`${below} [&>:not(summary)]:mt-3`}>
    <summary class={summary}>{label}</summary>
    {entries.length ? <dl class="grid gap-2 text-base">{entries.map(([key, value]) => <div class={line} key={key}>
      <dt>{hide(title(key))}</dt><dd class="font-semibold">{number(value)}</dd>
    </div>)}</dl> : <small>None</small>}
  </details>;
}

function Papers({ papers }: { papers: Admin['papers'] }) {
  const { count, pages, bytes, unknownBytes, accuracy } = papers;
  const unit = Math.min(4, Math.floor(Math.log10(Math.max(bytes, 1)) / 3));
  const size = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3 }).format(bytes / 1000 ** unit);
  const questions = Object.values(papers.questions).reduce((n, value) => n + value, 0);
  return <section class={`${box} max-[40rem]:order-1`}>
    <h2>Archive</h2>
    <div class={`${figures} grid-cols-[1fr_1fr_1.3fr]`}>
      <Figure value={number(count)}>Papers</Figure>
      <Figure value={number(pages)}>Pages</Figure>
      <Figure title={`${number(bytes)} bytes`} value={`${size} ${['B', 'kB', 'MB', 'GB', 'TB'][unit]}`}>Files</Figure>
    </div>
    {!!unknownBytes && <small>Size unknown for {countOf(unknownBytes, 'file')}</small>}
    <Counts label="Kind" counts={papers.kind} />
    <Counts label="Year" counts={papers.year} />
    <Counts label="Source" counts={papers.source} />
    <Counts label={`Open questions · ${number(questions)}`} counts={papers.questions} />
    <details class={`${below} [&>:not(summary)]:mt-3`}>
      <summary class={summary}>Reader &amp; tagger accuracy</summary>
      {accuracy.length ? <table class="w-full border-collapse text-left text-sm [&_:is(th,td)]:py-1 [&_:is(th,td)+:is(th,td)]:pl-2 [&_:is(th,td):last-child]:text-right">
        <thead><tr><th>Versions</th><th>Field</th><th>Right / checked</th></tr></thead>
        <tbody>{accuracy.map(({ by, field, right, corrected }) => <tr key={`${by}:${field}`}>
          <td>{by}</td><td>{title(field)}</td><td>{number(right)} / {number(corrected)}</td>
        </tr>)}</tbody>
      </table> : <small>No corrections</small>}
    </details>
  </section>;
}

function People({ data: { people, refused }, choose }: { data: Admin; choose: Choose }) {
  const { hide } = useRedaction();
  return <section class={`admin-people ${box} max-[40rem]:order-2`}>
    <h2>Access</h2>
    <small>{countOf(refused, 'refused sign-in')} since API start</small>
    {people.map(({ email, admin, sessions, connections }) => <div key={email} class={`${below} grid gap-2 text-base`}>
      <div class={line}><strong>{hide(email)}</strong>{admin && <small>Admin</small>}</div>
      {sessions.map(({ id, start, expires, current }) => <div class={line} key={id}>
        <div>{current ? 'This session' : 'Session'} · {when(start)}<small>Expires {when(expires)}</small></div>
        <button aria-label={current ? 'End this session' : `End session from ${when(start)} for ${hide(email, true)}`}
          onClick={() => choose({ end: { action: 'session', id }, label: `${email} · ${when(start)}`, current })}>End</button>
      </div>)}
      {connections.map(({ id, name, used }) => <div class={line} key={id}>
        <div>{hide(name)}<small>Used {when(used)}</small></div>
        <button aria-label={`End ${hide(name, true)} for ${hide(email, true)}`}
          onClick={() => choose({ end: { action: 'connection', id }, label: `${email} · ${name}` })}>End</button>
      </div>)}
      {!sessions.length && !connections.length && <small>No sessions or connections</small>}
    </div>)}
  </section>;
}

function Process({ choose }: { choose: Choose }) {
  const { hide } = useRedaction();
  const [focused, focus] = useState(false);
  const [all, setAll] = useState(false);
  const [input, setInput] = useState('');
  const id = input.trim().match(/^(?:(?:https?:\/\/[^/]+)?\/papers\/)?([a-zA-Z0-9_-]+)(?:[?#].*)?$/)?.[1];
  return <section class={`${box} max-[40rem]:order-3`} onPointerDown={e => {
    if (e.target instanceof HTMLButtonElement && document.activeElement instanceof HTMLInputElement) e.preventDefault();
  }}>
    <h2>Reprocess</h2>
    <div class="flex gap-2 *:flex-1">
      <button aria-pressed={!all} onClick={() => setAll(false)}>One paper</button>
      <button aria-pressed={all} onClick={() => setAll(true)}>All papers</button>
    </div>
    <div class="writing grid gap-3">
      {!all && <input aria-label="Paper link or ID" placeholder="Paper link or ID" value={focused ? input : hide(input, true)} autoCapitalize="off" autoComplete="off"
        onFocus={() => focus(true)} onBlur={() => focus(false)}
        onInput={e => setInput(e.currentTarget.value)} />}
      <div class="flex gap-2 *:flex-1">
        {(['read', 'tag'] as const).map(action => <button key={action} disabled={!all && !id}
          onClick={() => choose({ job: { action, id: all ? undefined : id } })}>{names[action]}</button>)}
      </div>
    </div>
  </section>;
}

function Confirm({ choice, close, done }: { choice: Choice; close: () => void; done: (message: string) => void }) {
  const { hide } = useRedaction();
  const [estimate, setEstimate] = useState<AdminEstimate>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if ('job' in choice) void api.adminJob(choice.job).then(setEstimate, err => setError(messageOf(err)));
  }, [choice]);
  async function start() {
    setBusy(true);
    try {
      if ('end' in choice) {
        const { count } = await api.adminEnd(choice.end, choice.current);
        if (choice.current) return;
        done(`${title(choice.end.action)} ${count ? 'ended' : 'already ended'}`);
      } else if (estimate) {
        const { count } = await api.adminJob({ ...choice.job, expected: estimate.count });
        done(`${names[choice.job.action]} · ${countOf(count, 'paper')} queued`);
      }
    } catch (err) {
      setBusy(false);
      setError(messageOf(err) + (err instanceof Refused ? '' : ' · Outcome unknown'));
    }
  }
  const action = 'end' in choice ? choice.current ? 'End this session' : `End ${choice.end.action}` : names[choice.job.action];
  return <Dialog title={action} close={() => { if (!busy) close(); }} look="open:grid gap-4 wrap-anywhere [&>.dialog-head]:m-0">
    {'end' in choice ? <p>{hide(choice.label)}</p> : <>
      <p>{choice.job.id ? hide(choice.job.id) : 'All papers'}</p>
      {estimate ? <strong class="font-condensed text-xl leading-tight font-semibold">{countOf(estimate.count, 'paper')} · Up to {usd(Math.ceil(estimate.usd * 100) / 100)} per attempt</strong> :
        !error && <p role="status">Estimating…</p>}
    </>}
    {error ? <p class="text-bad" role="alert">{hide(error)}</p> :
      ('end' in choice || !!estimate?.count) && <button class="main" disabled={busy} onClick={() => void start()}>{action}</button>}
  </Dialog>;
}

export function Dashboard() {
  const [version, setVersion] = useState(0);
  const [choice, choose] = useState<Choice>();
  const [message, setMessage] = useState<{ text: string }>();
  const notice = useNotice(message, () => setMessage(undefined));
  const result = useLoad('admin', version, api.admin);
  const refresh = () => setVersion(n => n + 1);
  const data = result?.data;
  useEffect(() => {
    const returned = (event: PageTransitionEvent) => { if (event.persisted) location.reload(); };
    const check = () => { if (!document.querySelector('dialog[open]')) refresh(); };
    window.addEventListener('pageshow', returned);
    window.addEventListener('focus', check);
    return () => {
      window.removeEventListener('pageshow', returned);
      window.removeEventListener('focus', check);
    };
  }, []);
  return <Personal key={data?.profile} profile={data?.profile ?? 'local'} dashboard><main class="m-auto max-w-[67rem] pt-[max(1rem,var(--inset-top))] pr-[calc(var(--end)+var(--rail-right,0px))] pb-[calc(var(--safe-bottom,var(--inset-bottom))+1rem)] pl-[calc(var(--start)+var(--rail-left,0px))] wrap-anywhere tabular-nums transition-none [--corner:max(1rem,var(--inset-bottom))]">
    <header class={`${line} mb-4`}>
      <a class="button plain wordmark text-xl text-quiet" href={location.protocol === 'file:' ? '?' : '/'}><Icon name="back" />papers</a>
      {data && <><h1 class="flex-1 border-l border-line pl-3 text-2xl">Admin</h1><button disabled={result.version !== version && !result.error} onClick={refresh}>Refresh</button></>}
    </header>
    {result?.error ? <ErrorMessage error={result.error} retry={refresh} /> :
      !data ? <p role="status">Loading…</p> : <div class="admin-grid grid content-start gap-3 min-[40rem]:grid-cols-2">
        <div class={column}>
          <Status data={data} choose={choose} />
          <Papers papers={data.papers} />
          <Process choose={choose} />
        </div>
        <div class={column}>
          <Budget budget={data.budget} />
          <People data={data} choose={choose} />
        </div>
      </div>}
    {choice && data && <Confirm choice={choice} close={() => { choose(undefined); refresh(); }}
      done={text => { choose(undefined); setMessage({ text }); refresh(); }} />}
    {message && <div class="corner"><div role="status" {...notice}><span>{message.text}</span>
      <button aria-label="Dismiss" onClick={() => setMessage(undefined)}><Icon name="close" /></button></div></div>}
  </main></Personal>;
}
