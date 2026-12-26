import { countQueue } from '../../shared/count.js';
import type { List } from '../../shared/types.js';
import { api } from '../api.js';
import { useSearch } from '../finder.js';
import { ago } from '../format.js';
import { useLoad } from '../hooks.js';
import { Icon } from '../icons.js';
import { navigate } from '../router.js';
import { Problem, ThingList, useTitle } from '../ui.js';
import { LIST_TITLES } from './list.js';

export const LIST_ORDER: List[] = ['missing', 'low', 'in_use', 'unplaced', 'for_sale', 'gone'];

export function HomePage({ query }: { query: string }) {
  useTitle('Find');
  const { results, error } = useSearch(query);
  const setQuery = (text: string) =>
    navigate(text ? `/?q=${encodeURIComponent(text)}` : '/', { replace: true });

  return (
    <main>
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
          {results && results.length > 0 && <ThingList things={results} />}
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

function Overview() {
  const { data, error } = useLoad(api.overview, []);
  const next = data && countQueue(data.places)[0];

  return (
    <>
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
      {next && (
        <a class="next-count" href={`/count/${next.code}`}>
          <Icon name="count" />
          <span>
            <b>Count {next.name} next</b>
            <small>{next.lastCountedAt ? `Last counted ${ago(next.lastCountedAt)}` : 'Never counted'}</small>
          </span>
          <Icon name="chevron" />
        </a>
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
