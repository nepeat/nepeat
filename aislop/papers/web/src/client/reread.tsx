import { ConfirmButton } from '@aislop/frontend/confirm-button';
import { useQuery } from '@aislop/frontend/query';
import { useRedaction } from './cover.js';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Paper, Reread } from '../shared/types.js';
import { api, Gone } from './api.js';
import { messageOf, poll } from './hooks.js';
import { Icon } from './icons.js';
import { useNotice } from './notice.js';
import { long } from './rules.js';
import { client, queries, refresh } from './server.js';

function Result({ result }: { result: Reread }) {
  const { hide } = useRedaction();
  const failed = result.state === 'failed';
  return <span class="result block font-condensed text-base leading-tight font-medium" role={failed ? 'alert' : 'status'}>
    <b class={`block ${failed ? 'text-bad' : 'text-good'}`}>{failed ? 'Reparse failed' : 'Read by Sonnet'} · {long(result.day)}{failed && result.used && ' · No tries left'}</b>
    {hide(failed ? result.error || 'Could not read this paper' : result.changes?.join(' · ') || 'No changes')}
  </span>;
}

const loadedAt = (query: { queryKey: readonly unknown[] }) => client.getQueryState(query.queryKey)?.dataUpdatedAt ?? 0;

export function useReread(doc: Paper | undefined, busy: boolean) {
  const { hide } = useRedaction();
  const active = useRef(new Set<string>());
  /** When the result of a paper was there. What was loaded before that knows nothing of it. */
  const ended = useRef(new Map<string, number>());
  const isNews = (paper: Paper) => loadedAt(queries.paper(paper.id)) >= (ended.current.get(paper.id) ?? 0);
  const [running, setRunning] = useState<string[]>([]);
  const { dataUpdatedAt: listedAt } = useQuery({ ...queries.catalog, enabled: false }, client);
  const [last, setLast] = useState<{ id: string; title: string; result: Reread }>();
  const [problem, setProblem] = useState<{ id: string; message: string }>();

  async function follow(paper: Paper, start: boolean) {
    const { id } = paper;
    if (active.current.has(id)) return;
    active.current.add(id);
    setRunning([...active.current]);
    try {
      let result = paper.reread;
      if (start) {
        setProblem(undefined);
        try {
          result = await api.reread(id);
        } catch (err) {
          const check = await api.detail(id).catch(() => undefined);
          if (!check?.reread || (check.reread.state === 'failed' && !check.reread.used)) throw err;
          result = check.reread;
        }
      }
      while (result?.state === 'running') {
        paper = await poll(() => api.detail(id));
        result = paper.reread;
      }
      if (result) {
        ended.current.set(id, Date.now());
        setLast({ id, title: paper.title, result });
      }
    } catch (err) {
      if (!(err instanceof Gone)) setProblem({ id, message: messageOf(err) });
    } finally {
      active.current.delete(id);
      setRunning([...active.current]);
      refresh();
    }
  }

  useEffect(() => {
    if (doc?.reread?.state === 'running' && isNews(doc)) void follow(doc, false);
  }, [doc]);
  // The paper can be there before the list that says it is not asked about any more, and then its result is still to be shown.
  useEffect(() => {
    if (doc?.reread && doc.reread.state !== 'running' && last?.id === doc.id && isNews(doc) && listedAt >= ended.current.get(doc.id)!) setLast(undefined);
  }, [doc, listedAt]);

  const result = last && last.id === doc?.id ? last.result : doc?.reread;
  const pending = doc && (running.includes(doc.id) || result?.state === 'running');
  const error = problem && problem.id === doc?.id && !result?.used && problem.message;
  const complete = doc && doc.pages > 0 && doc.ready === doc.pages;
  const left = !result || !result.used && result.state !== 'done' ? 1 : 0;
  const start = complete && !pending && !busy && left ? () => void follow(doc, true) : undefined;
  const reread = complete && <div class="reread grid min-w-0 justify-items-start gap-2 font-condensed text-base leading-tight font-semibold wrap-anywhere [.check-head_&]:ml-auto [.paper>&]:mb-3">
    {pending ? <span role="status">Reparsing…<progress aria-label="Reparsing" /></span> : <>
      {error ? <span class="text-bad" role="alert">{hide(error)}</span> : result && <Result result={result} />}
      {left > 0 && <ConfirmButton question="Reparse?" class="min-h-touch! px-4 py-2 text-base" disabled={!start} onClick={start} aria-description="One try per paper">
        Reparse<small class="border-l border-faint pl-2" aria-hidden="true">1 try</small>
      </ConfirmButton>}
    </>}
  </div>;
  const box = useNotice(last?.result.state === 'failed' ? undefined : last, () => setLast(undefined));
  const notice = last && last.id !== doc?.id && <div class="reread-notice flex max-w-full items-center gap-3 rounded-md bg-surface p-3 wrap-anywhere [.check-head_&]:basis-full" {...box}>
    <span class="min-w-0 flex-1"><strong class="line-clamp-2 text-balance">{hide(last.title)}</strong><Result result={last.result} /></span>
    <button class="min-h-touch! min-w-touch p-2!" aria-label="Dismiss" onClick={() => setLast(undefined)}><Icon name="close" /></button>
  </div>;
  return {
    reread, notice, reparse: { start, left },
    /** Without the button, which the menu of a paper has, until there is something to say. */
    outcome: (pending || error || result) && reread,
  };
}
