import { countQueue } from '../../shared/count.js';
import type { List, Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { useSearch } from '../finder.js';
import { ago } from '../format.js';
import { useLoad } from '../hooks.js';
import { Icon } from '../icons.js';
import { navigate } from '../router.js';
import { History, Problem, Section, ThingList, useTitle } from '../ui.js';
import { useRoomy } from '../wide/use-wide.js';
import { useHistory } from './history.js';
import { LIST_TITLES } from './list.js';

export const LIST_ORDER: List[] = ['missing', 'low', 'in_use', 'unplaced', 'for_sale', 'gone'];

export function HomePage({ query }: { query: string }) {
  useTitle('Find');
  const { results, error } = useSearch(query);
  const setQuery = (text: string) =>
    navigate(text ? `/?q=${encodeURIComponent(text)}` : '/', { replace: true });

  return (
    <main class="home">
      <h1 class="wordmark">binventory</h1>
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          event.currentTarget.querySelector('input')?.blur();
        }}
      >
        <input
          class="search"
          type="search"
          aria-label="Search"
          placeholder="Name, serial, tag or bin code"
          value={query}
          autocomplete="off"
          enterkeyhint="search"
          onInput={(event) => setQuery(event.currentTarget.value)}
        />
      </form>
      <Problem text={error} />
      {query.trim() ? (
        <>
          {results && results.length > 0 && <ThingList things={results} open={({ code }) => `/${code}?q=${encodeURIComponent(query.trim())}`} />}
          {results?.length === 0 && (
            <div class="empty">
              <p>Nothing matches “{query.trim()}”.</p>
              <a class="button" href="/new">
                Add an item
              </a>
            </div>
          )}
        </>
      ) : (
        <Overview />
      )}
    </main>
  );
}

const COUNTS_SHOWN = 3;
const EVENTS_SHOWN = 8;

function Overview() {
  const isRoomy = useRoomy();
  const { data, error } = useLoad(api.overview, []);
  const queue = data ? countQueue(data.places) : [];
  const [next] = queue;

  return (
    <>
      <div class="home-parts">
        <div>
          <div class="actions">
            <a class="action action-main" href="/move">
              <Icon name="move" />
              Move
            </a>
            <a class="action" href="/stow">
              <Icon name="stow" />
              Stow
            </a>
            <a class="action" href="/new">
              <Icon name="add" />
              Add
            </a>
          </div>
          <Problem text={error} />
          {next && !isRoomy && (
            <a class="next-count" href={`/count/${next.code}`}>
              <Icon name="count" />
              <span>
                <b>Count {next.name} next</b>
                <small>{counted(next)}</small>
              </span>
              <Icon name="chevron" />
            </a>
          )}
          {next && isRoomy && (
            <Section title="Count next" action={<a href="/count">All {queue.length}</a>}>
              <ul class="lists">
                {queue.slice(0, COUNTS_SHOWN).map((place) => (
                  <li key={place.code}>
                    <a href={`/count/${place.code}`}>
                      <span>
                        <b>{place.name}</b>
                        <small>{counted(place)}</small>
                      </span>
                      <Icon name="chevron" />
                    </a>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {data && (
            <ul class="lists">
              {LIST_ORDER.filter((list) => data.lists[list] > 0).map((list) => (
                <li key={list}>
                  <a href={`/list/${list}`}>
                    <span>{LIST_TITLES[list]}</span>
                    <b>{data.lists[list]}</b>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
        {isRoomy && <RecentActivity />}
      </div>
      <footer class="footer">
        <a href="/labels">Print labels</a>
        <a href="/scripts">Barcode scripts</a>
        <a href="/orders">Orders</a>
        <a href="/types">Types</a>
        <a href="/history">History</a>
        <a href="/account">Account</a>
      </footer>
    </>
  );
}

const counted = (place: Thing) => (place.lastCountedAt ? `Last counted ${ago(place.lastCountedAt)}` : 'Never counted');

function RecentActivity() {
  const { events, error } = useHistory();
  return (
    <Section title="Recent activity" action={<a href="/history">All</a>}>
      <Problem text={error} />
      <History events={events.slice(0, EVENTS_SHOWN)} open={(code) => `/${code}?list=history`} />
    </Section>
  );
}
