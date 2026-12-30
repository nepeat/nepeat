import { useRedaction } from './cover.js';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Paper, Reread } from '../shared/types.js';
import { api, Gone } from './api.js';
import { messageOf, poll } from './hooks.js';
import { Icon } from './icons.js';
import { useNotice } from './notice.js';
import { long } from './rules.js';
import { refresh } from './server.js';

function Result({ result }: { result: Reread }) {
  const { hide } = useRedaction();
  const failed = result.state === 'failed';
  return <span class="result" role={failed ? 'alert' : 'status'}>
    <b>{failed ? 'Reparse failed' : 'Read by Sonnet'} · {long(result.day)}{failed && result.used && ' · No tries left'}</b>
    {hide(failed ? result.error || 'Could not read this paper' : result.changes?.join(' · ') || 'No changes')}
  </span>;
}

export function useReread(doc: Paper | undefined, busy: boolean) {
  const { hide } = useRedaction();
  const active = useRef(new Set<string>());
  const [running, setRunning] = useState<string[]>([]);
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
      if (result) setLast({ id, title: paper.title, result });
    } catch (err) {
      if (!(err instanceof Gone)) setProblem({ id, message: messageOf(err) });
    } finally {
      active.current.delete(id);
      setRunning([...active.current]);
      refresh();
    }
  }

  useEffect(() => {
    if (doc?.reread?.state === 'running') void follow(doc, false);
    else if (doc?.reread && last?.id === doc.id) setLast(undefined);
  }, [doc]);

  const result = last && last.id === doc?.id ? last.result : doc?.reread;
  const pending = doc && (running.includes(doc.id) || result?.state === 'running');
  const error = problem && problem.id === doc?.id && !result?.used && problem.message;
  const complete = doc && doc.pages > 0 && doc.ready === doc.pages;
  const left = !result || !result.used && result.state !== 'done' ? 1 : 0;
  const start = complete && !pending && !busy && left ? () => void follow(doc, true) : undefined;
  const reread = complete && <div class="reread">
    {pending ? <span role="status">Reparsing…<progress aria-label="Reparsing" /></span> : <>
      {error ? <span role="alert">{hide(error)}</span> : result && <Result result={result} />}
      {left > 0 && <button disabled={!start} onClick={start} aria-description="One try per paper">
        Reparse<small aria-hidden="true">1 try</small>
      </button>}
    </>}
  </div>;
  const box = useNotice(last?.result.state === 'failed' ? undefined : last, () => setLast(undefined));
  const notice = last && last.id !== doc?.id && <div class="reread-notice" {...box}>
    <span><strong>{hide(last.title)}</strong><Result result={last.result} /></span>
    <button aria-label="Dismiss" onClick={() => setLast(undefined)}><Icon name="close" /></button>
  </div>;
  return {
    reread, notice, reparse: { start, left },
    /** Without the button, which the menu of a paper has, until there is something to say. */
    outcome: (pending || error || result) && reread,
  };
}
