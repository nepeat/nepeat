import { useEffect, useState } from 'preact/hooks';
import type { HistoryEvent } from '../../shared/types.js';
import { api } from '../api.js';
import { useAction, useLive } from '../hooks.js';
import { History, Problem, useTitle } from '../ui.js';

const PAGE_SIZE = 50;

export function useHistory() {
  const { data, error } = useLive(() => api.history(), []);
  const [older, setOlder] = useState<HistoryEvent[]>([]);
  const [finished, setFinished] = useState(false);
  const { busy, error: olderError, run } = useAction();
  const events = [...(data ?? []), ...older];
  useEffect(() => {
    setOlder([]);
    setFinished(false);
  }, [data]);

  const loadOlder = () =>
    run(async () => {
      const more = await api.history(events.at(-1)?.id);
      setOlder([...older, ...more]);
      setFinished(more.length < PAGE_SIZE);
    });

  const more = data?.length === PAGE_SIZE && !finished && (
    <button type="button" class="wide" disabled={busy} onClick={loadOlder}>
      Show older
    </button>
  );
  return { events, more, error: error ?? olderError };
}

export function HistoryPage() {
  useTitle('History');
  const { events, more, error } = useHistory();
  return (
    <main>
      <h1>History</h1>
      <Problem text={error} />
      <History events={events} open={(code) => `/${code}?list=history`} />
      {more}
    </main>
  );
}
