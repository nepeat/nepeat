import { useRef } from 'preact/hooks';
import type { HistoryEvent } from '../../shared/types.js';
import { api } from '../api.js';
import { useAction, useLive } from '../hooks.js';
import { History, Problem, useTitle } from '../ui.js';

const PAGE_SIZE = 50;

/** Loading it again brings back as many pages as are open. */
export function useHistory(load = api.history) {
  const pages = useRef(1);
  const { data, error, reload } = useLive(async () => {
    const events: HistoryEvent[] = [];
    for (let page = 1; page <= pages.current; page++) {
      const next = await load(events.at(-1)?.id);
      events.push(...next);
      if (next.length < PAGE_SIZE) return { events, hasMore: false };
    }
    return { events, hasMore: true };
  }, [load]);
  const { busy, run } = useAction();
  const loadOlder = () =>
    run(async () => {
      pages.current++;
      await reload();
    });

  const more = data?.hasMore && (
    <button type="button" class="wide" disabled={busy} onClick={loadOlder}>
      Show older
    </button>
  );
  return { events: data?.events ?? [], more, error };
}

export function HistoryPage() {
  useTitle('History');
  const { events, more, error } = useHistory();
  return (
    <main class="lines">
      <h1>History</h1>
      <Problem text={error} />
      <History events={events} open={(code) => `/${code}?list=history`} />
      {more}
    </main>
  );
}
