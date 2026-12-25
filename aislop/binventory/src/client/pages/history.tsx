import { useState } from 'preact/hooks';
import type { HistoryEvent } from '../../shared/types.js';
import { api } from '../api.js';
import { useAction, useLoad } from '../hooks.js';
import { History, Problem, useTitle } from '../ui.js';

const PAGE_SIZE = 50;

export function HistoryPage() {
  useTitle('History');
  const { data, error } = useLoad(() => api.history(), []);
  const [older, setOlder] = useState<HistoryEvent[]>([]);
  const [finished, setFinished] = useState(false);
  const { busy, error: olderError, run } = useAction();
  const events = [...(data ?? []), ...older];

  const loadOlder = () =>
    run(async () => {
      const more = await api.history(events.at(-1)?.id);
      setOlder([...older, ...more]);
      setFinished(more.length < PAGE_SIZE);
    });

  return (
    <main>
      <h1>History</h1>
      <Problem text={error ?? olderError} />
      <History events={events} />
      {data && data.length === PAGE_SIZE && !finished && (
        <button type="button" class="wide" disabled={busy} onClick={loadOlder}>
          Show older
        </button>
      )}
    </main>
  );
}
