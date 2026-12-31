import { ACTIVITIES, type Activity } from '../../shared/activity.js';
import { usePages } from '../pages.js';
import { navigate } from '../router.js';
import { queries } from '../server.js';
import { History, Problem, Section, useTitle } from '../ui.js';

export function useSubjectHistory(path: string) {
  const { data, busy, next, error } = usePages(`history:${path}`, queries.subjectHistory(path));
  if (!error && !data?.rows.length) return null;
  return (
    <Section title="History">
      <Problem text={error} />
      <History events={data?.rows ?? []} />
      {data && data.rows.length < data.total && <button type="button" class="wide" disabled={busy} onClick={next}>Show older</button>}
    </Section>
  );
}

export function useHistory(activity: Activity | 'disposals' = 'all') {
  const { data, error, busy, next } = usePages(activity, activity === 'disposals' ? queries.disposals : queries.history(activity));
  const more = data?.hasMore && (
    <button type="button" class="wide" disabled={busy} onClick={next}>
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
        class="order-1 ml-auto w-auto min-w-0"
        aria-label="Filter history"
        value={activity}
        onChange={(event) => navigate(activityAddress(event.currentTarget.value as Activity), { replace: true })}
      >
        {Object.entries(ACTIVITIES).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </select>
      <a class="order-2 py-3 font-condensed text-lg leading-[normal] font-semibold" href="/pace">Pace</a>
    </>
  );
}

export function HistoryPage({ activity }: { activity: Activity }) {
  useTitle('History');
  const { events, more, error, empty } = useHistory(activity);
  return (
    <main class="lines">
      <header class="section-head">
        <h1 class="flex-none">History</h1>
        <ActivityFilter activity={activity} />
      </header>
      <Problem text={error} />
      <History events={events} open={(code) => activityAddress(activity, code)} />
      {empty}
      {more}
    </main>
  );
}
