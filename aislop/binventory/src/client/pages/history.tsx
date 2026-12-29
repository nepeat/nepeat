import { useMemo } from 'preact/hooks';
import { ACTIVITIES, type Activity } from '../../shared/activity.js';
import type { HistoryEvent } from '../../shared/types.js';
import { api } from '../api.js';
import { useAction, useLive } from '../hooks.js';
import { navigate } from '../router.js';
import { History, Problem, useTitle } from '../ui.js';

const PAGE_SIZE = 50;

/** Loading it again brings back as many pages as are open. */
export function useHistory(load = api.history, activity: Activity = 'all') {
  const pages = useMemo(() => ({ current: 1 }), [activity]);
  const { data: loaded, error, reload } = useLive(async () => {
    const events: HistoryEvent[] = [];
    for (let page = 1; page <= pages.current; page++) {
      const next = await load(events.at(-1)?.id, activity);
      events.push(...next);
      if (next.length < PAGE_SIZE) return { activity, events, hasMore: false };
    }
    return { activity, events, hasMore: true };
  }, [load, activity]);
  const data = loaded?.activity === activity ? loaded : undefined;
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
  const empty = data?.events.length === 0 && <p class="empty" role="status">No activity here yet.</p>;
  return { events: data?.events ?? [], more, error, empty };
}

export const activityAddress = (activity: Activity, code?: string) => {
  const list = code ? `/${code}?list=history` : '/history';
  return activity === 'all' ? list : `${list}${code ? '&' : '?'}activity=${activity}`;
};

export function ActivityFilter({ activity }: { activity: Activity }) {
  return (
    <>
      <select
        class="activity-filter"
        aria-label="Filter history"
        value={activity}
        onChange={(event) => navigate(activityAddress(event.currentTarget.value as Activity), { replace: true })}
      >
        {Object.entries(ACTIVITIES).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </select>
      <a class="pace-link" href="/pace">Pace</a>
    </>
  );
}

export function HistoryPage({ activity }: { activity: Activity }) {
  useTitle('History');
  const { events, more, error, empty } = useHistory(api.history, activity);
  return (
    <main class="lines">
      <header class="section-head">
        <h1>History</h1>
        <ActivityFilter activity={activity} />
      </header>
      <Problem text={error} />
      <History events={events} open={(code) => activityAddress(activity, code)} />
      {empty}
      {more}
    </main>
  );
}
