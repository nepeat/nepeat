import type { List } from '../../shared/types.js';
import { api } from '../api.js';
import { useLive } from '../hooks.js';
import { Problem, ThingList, useTitle } from '../ui.js';

export const LIST_TITLES: Record<List, string> = {
  low: 'Running low or out',
  missing: 'Unverified or lost',
  for_sale: 'To sell',
  in_use: 'In use',
  unplaced: 'No location recorded',
  gone: 'Sold, given away or thrown out',
};

export function ListPage({ list }: { list: List }) {
  useTitle(LIST_TITLES[list]);
  const { data, error } = useLive(() => api.list(list), [list]);
  return (
    <main class="lines">
      <h1>{LIST_TITLES[list]}</h1>
      <Problem text={error} />
      {data && data.length > 0 && <ThingList things={data} open={({ code }) => `/${code}?list=${list}`} />}
      {data?.length === 0 && <p class="empty">Nothing here right now.</p>}
    </main>
  );
}
