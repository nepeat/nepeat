import { clearAsin, pieceLabel } from '../../shared/amazon.js';
import { countQueue } from '../../shared/count.js';
import { fullName } from '../../shared/names.js';
import type { List, Overview, Thing } from '../../shared/types.js';
import { CatLink } from '../cat.js';
import { useSearch } from '../finder.js';
import { ago } from '../format.js';
import { HintResults, useHintSearch } from '../hints.js';
import { Icon } from '../icons.js';
import { SelectItems } from '../item-actions.js';
import { OpenPicks } from '../pick-lists.js';
import { ReturnAttention } from '../return-checks.js';
import { addFromScan, navigate, searchLink } from '../router.js';
import { queries, useServer } from '../server.js';
import { History, Names, Problem, Section, ThingList, useTitle } from '../ui.js';
import { useRoomy } from '../wide/use-wide.js';
import { useHistory } from './history.js';
import { LIST_TITLES } from './list.js';
import { ForWriters, mayWrite, useMayWrite } from '../rights.js';

export const LIST_ORDER: List[] = ['missing', 'low', 'dates', 'to_scan', 'in_use', 'unplaced', 'for_sale', 'gone'];

export function HomePage({ query, scanned = false }: { query: string; scanned?: boolean }) {
  useTitle('Find');
  const { results, total, more, error } = useSearch(query, { remember: true, scanned });
  const hints = useHintSearch(query);
  const setQuery = (text: string) =>
    navigate(searchLink(text), { replace: true });

  return (
    <main class="home">
      <div class="cat-brand flex-wrap">
        <h1 class="wordmark">binventory</h1>
        <CatLink />
        {query.trim() ? <SelectItems things={results} total={total} /> : <a class="button link" href="/tags">Tags</a>}
      </div>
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
        <span class="unseen" role="status">{query.trim() && results && `${total} found`}</span>
      </form>
      <Problem text={error} />
      {query.trim() ? (
        <>
          {results && results.length > 0 && (
            <>
              <ThingList things={results} query={query} canTake open={({ code }) => searchLink(query.trim(), `/${code}`, scanned)} />
              {more}
            </>
          )}
          {results && <HintResults {...hints} query={query} />}
          {results?.length === 0 && hints.hits?.length === 0 && (
            <div class="empty">
              <p>Nothing matches “{query.trim()}”.</p>
              <ForWriters><a class="button" href={pieceLabel(query) || clearAsin(query) ? addFromScan(query) : '/new'}>
                Add an item
              </a></ForWriters>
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

export function DateFlag({ dates }: { dates: Overview['dates'] }) {
  if (!dates || (!dates.past && !dates.soon)) return null;
  return (
    <a class="date-flag" href="/list/dates">
      <Icon name="dates" />
      <span>
        <b>{LIST_TITLES.dates}</b>
        <span>{dates.past} past</span>
        <span>{dates.soon} soon</span>
      </span>
      <Icon name="chevron" />
    </a>
  );
}

export const FirstPlace = () => !mayWrite() ? <p class="empty">Nothing here yet.</p> : <p class="empty">Start by <a href="/new?as=location">adding a room</a> or <a href="/new?as=bin">a bin</a>.</p>;

export function HomeReminders({ overview }: { overview: Overview | undefined }) {
  return (
    <div class="home-reminders" role="group" aria-label="Reminders">
      <OpenPicks />
      <DateFlag dates={overview?.dates} />
      <ReturnAttention due={overview?.returns} />
      {!!overview?.loans && (
        <a href="/loans">
          <Icon name="lend" />
          <span><b>Lent out</b><span>{overview.loans} {overview.loans === 1 ? 'loan' : 'loans'}</span></span>
          <Icon name="chevron" />
        </a>
      )}
    </div>
  );
}

function Overview() {
  const isRoomy = useRoomy();
  const writes = useMayWrite();
  const { data, error } = useServer(queries.home);
  const queue = data ? countQueue(data.places) : [];
  const [next] = queue;

  return (
    <div class="home-parts">
      <div>
        <div class="actions">
          <a class="action bg-label text-on-label" href="/move">
            <Icon name="move" />
            Move
          </a>
          <a class="action" href="/stow">
            <Icon name="stow" />
            Stow
          </a>
          {writes ? <a class="action" href="/new">
            <Icon name="add" />
            Add
          </a> : <a class="action" href="/count">
            <Icon name="count" />
            Count
          </a>}
        </div>
        <Problem text={error} />
        {data?.empty && <FirstPlace />}
        <HomeReminders overview={data} />
        {next && !isRoomy && (
          <a class="next-count mt-2 flex items-center gap-3 rounded-md bg-surface p-[0.85rem] wrap-anywhere no-underline [&>.icon:last-child]:w-4 [&>.icon:last-child]:text-quiet" href={`/count/${next.code}`}>
            <Icon name="count" />
            <span class="flex-1">
              <b>
                Count <Names text={fullName(next)} /> next
              </b>
              <small class="block">{counted(next)}</small>
            </span>
            <Icon name="chevron" />
          </a>
        )}
        {next && isRoomy && (
          <Section title="Count next" action={<a href="/count">All {data?.home?.toCount ?? queue.length}</a>}>
            <ul class="lists">
              {queue.slice(0, COUNTS_SHOWN).map((place) => (
                <li key={place.id}>
                  <a href={`/count/${place.code}`}>
                    <span>
                      <b>
                        <Names text={fullName(place)} />
                      </b>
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
            {!!data.suggestions && (
              <li><a href="/suggestions"><span>Suggestions</span><b>{data.suggestions}</b></a></li>
            )}
            {LIST_ORDER.filter((list) => list !== 'dates' && data.lists[list] > 0).map((list) => (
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
