import type { List } from '../../shared/types.js';
import { api } from '../api.js';
import { useLive } from '../hooks.js';
import { SelectItems } from '../item-actions.js';
import { Problem, ThingList, useTitle } from '../ui.js';
import { DatesPage } from './dates.js';

export const LIST_TITLES: Record<List, string> = {
  low: 'Running low or out',
  dates: 'Lot dates',
  missing: 'Unverified or lost',
  to_scan: 'To scan',
  for_sale: 'To sell',
  in_use: 'In use',
  unplaced: 'No location recorded',
  gone: 'Sold, given away or thrown out',
};

export function ListPage({ list, url }: { list: List; url: URL }) {
  return list === 'dates' ? <DatesPage url={url} /> : <ThingsPage list={list} />;
}

function ThingsPage({ list }: { list: Exclude<List, 'dates'> }) {
  useTitle(LIST_TITLES[list]);
  const { data, error } = useLive(() => api.list(list), [list]);
  return (
    <main class="lines">
      <header class="section-head">
        <h1>{LIST_TITLES[list]}</h1>
        <SelectItems things={data} />
      </header>
      {list === 'to_scan' && <p>One-offs without a digital copy. Open one and tap Scanned when it is done.</p>}
      <Problem text={error} />
      {data && data.length > 0 && <ThingList things={data} open={({ code }) => `/${code}?list=${list}`} />}
      {data?.length === 0 && <p class="empty">Nothing here right now.</p>}
    </main>
  );
}
