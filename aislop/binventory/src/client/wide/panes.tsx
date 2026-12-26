import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { listAddress, placeAddress, searchAddress, type ListName } from '../../shared/addresses.js';
import { countQueue } from '../../shared/count.js';
import { SEARCH_LIMIT } from '../../shared/match.js';
import { holderProblem } from '../../shared/move.js';
import { isGone, type Overview, type Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { ThingPicker } from '../finder.js';
import { ago } from '../format.js';
import { useLive } from '../hooks.js';
import { useHistory } from '../pages/history.js';
import { LIST_ORDER } from '../pages/home.js';
import { LIST_TITLES } from '../pages/list.js';
import { navigate } from '../router.js';
import { History, Path, Problem, ThingList, useTitle } from '../ui.js';
import { takeFocus } from './keys.js';
import { Tree } from './tree.js';
import { useLayout } from './use-wide.js';

function PageTitle({ title }: { title: string }) {
  useTitle(title);
  return null;
}

interface PaneProps {
  title: ComponentChildren;
  name: string;
  address: string;
  note?: ComponentChildren;
  above?: ComponentChildren;
  /** The opened thing, undefined when the list has the page to itself. */
  opened: string | null | undefined;
  isMain?: boolean;
  /** What the rows were made from, undefined until it belongs to this address. */
  shows: unknown;
  children: ComponentChildren;
}

function Pane({ title, name, address, note, above, opened, isMain = !opened, shows, children }: PaneProps) {
  const pane = useRef<HTMLElement>(null);
  useEffect(() => {
    pane.current?.scrollTo(0, 0);
  }, [address]);
  const isThere = shows !== undefined;
  useEffect(() => {
    pane.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    if (isThere) takeFocus(pane.current);
  }, [opened, isThere]);
  const Title = isMain ? 'h1' : 'h2';
  return (
    <section class="pane pane-list" aria-label={name} role={isMain ? 'main' : undefined} ref={pane}>
      {isMain && <PageTitle title={name} />}
      <header class="pane-head">
        {above}
        <Title class="pane-title">
          <a href={address}>{title}</a>
        </Title>
        {note && <small>{note}</small>}
      </header>
      {children}
    </section>
  );
}

const things = (count: number) => `${count} ${count === 1 ? 'thing' : 'things'}`;
const counted = (place: Thing) => (place.lastCountedAt ? `counted ${ago(place.lastCountedAt)}` : 'never counted');

const LOOKS_LIKE_A_CODE = /^\S*\d\S*$/;

export function SearchPane({ query, opened }: { query: string; opened: string | null }) {
  const { data, error } = useLive(async () => ({ query, things: await api.search(query) }), [query]);
  const results = data?.things ?? [];
  const isCurrent = data?.query === query;
  const note = results.length === SEARCH_LIMIT ? `The first ${SEARCH_LIMIT} matches` : `${results.length} found`;
  return (
    <Pane title={`“${query}”`} name={`Search for ${query}`} address={searchAddress(query)} note={data && note} opened={opened} shows={isCurrent ? data : undefined}>
      <Problem text={error} />
      {results.length > 0 && (
        <ThingList
          things={results}
          dense={{ open: ({ code }) => `/${code}?q=${encodeURIComponent(query)}`, opened, lookInside: ({ code }) => placeAddress(code) }}
        />
      )}
      {isCurrent && results.length === 0 && (
        <div class="empty">
          <p>Nothing matches “{query}”.</p>
          <div class="buttons">
            {LOOKS_LIKE_A_CODE.test(query) && (
              <a class="button" href={`/new?serial=${encodeURIComponent(query)}`}>
                Add an item with this serial number
              </a>
            )}
            <a class="button" href="/new">
              Add an item
            </a>
          </div>
        </div>
      )}
    </Pane>
  );
}

export function ListPane({ list, opened }: { list: Exclude<ListName, 'history'>; opened: string | null }) {
  const { data, error } = useLive(() => api.list(list), [list]);
  return (
    <Pane title={LIST_TITLES[list]} name={LIST_TITLES[list]} address={listAddress(list)} note={data && things(data.length)} opened={opened} shows={data}>
      <Problem text={error} />
      {data && data.length > 0 && (
        <ThingList
          things={data}
          dense={{ open: ({ code }) => `/${code}?list=${list}`, opened, lookInside: ({ code }) => placeAddress(code) }}
        />
      )}
      {data?.length === 0 && <p class="empty">Nothing here right now.</p>}
    </Pane>
  );
}

export function HistoryPane({ title = 'History', opened }: { title?: string; opened?: string | null }) {
  const { events, more, error } = useHistory();
  return (
    <Pane title={title} name={title} address="/history" opened={opened} isMain={opened === null} shows={events[0]}>
      <Problem text={error} />
      <History events={events} open={(code) => `/${code}?list=history`} opened={opened ?? null} />
      {more}
    </Pane>
  );
}

export function QueuePane({ overview, opened }: { overview: Overview | undefined; opened: string | null }) {
  const queue = overview && countQueue(overview.places);
  return (
    <Pane title="Count a bin" name="Count" address="/count" note="Waited longest first" opened={opened} shows={queue?.length}>
      {!opened && (
        <ThingPicker
          camera
          label="Code or name of another bin"
          check={holderProblem}
          onPick={({ code }) => navigate(`/count/${code}`)}
        />
      )}
      {queue && queue.length > 0 && (
        <ThingList things={queue} dense={{ open: ({ code }) => `/count/${code}`, opened, date: 'counted' }} />
      )}
      {queue?.length === 0 && <p class="empty">Nothing to count yet. Stow something first.</p>}
    </Pane>
  );
}

export function ContentsPane({ code, opened }: { code: string; opened: string | null | undefined }) {
  const { data, error } = useLive(() => api.detail(code), [code]);
  const place = data?.thing;
  const title = place && (
    <>
      {place.elevation && <b class="elevation">{place.elevation}</b>}
      {place.name}
    </>
  );
  return (
    <Pane
      title={title ?? code}
      name={place?.name ?? code}
      address={placeAddress(code)}
      above={place && place.path.length > 0 && <Path path={place.path} links />}
      note={place && `${things(data.contents.length)}, ${counted(place)}`}
      opened={opened}
      isMain={false}
      shows={place?.code === code ? data : undefined}
    >
      <Problem text={error} />
      {data && data.contents.length > 0 && (
        <ThingList
          things={data.contents}
          showPath={false}
          dense={{ open: (thing) => `/${thing.code}?in=${code}`, opened: opened ?? null, lookInside: (thing) => placeAddress(thing.code) }}
        />
      )}
      {data?.contents.length === 0 && <p class="empty">Nothing in here yet.</p>}
    </Pane>
  );
}

const listOf = (thing: Thing): ListName => {
  if (isGone(thing.state)) return 'gone';
  return thing.state === 'in_use' ? 'in_use' : 'unplaced';
};

interface PlacePanesProps {
  url: URL;
  overview: Overview | undefined;
  place: string | null;
  opened: string | null;
}

export function PlacePanes({ url, overview, place, opened }: PlacePanesProps) {
  const item = place === null ? opened : null;
  const { data: found } = useLive(async () => (item ? (await api.detail(item)).thing : null), [item]);
  const shown = place ?? (found?.code === item ? found?.parent : null);
  const isPair = useLayout() === 'pair';
  const isPlaceOpened = shown !== null && shown === opened;

  useEffect(() => {
    if (found && found.code === item && found.parent === null) {
      navigate(`${url.pathname}?list=${listOf(found)}`, { replace: true });
    }
  }, [found]);

  return (
    <>
      {(!isPair || isPlaceOpened) && <Tree places={overview?.places ?? []} current={shown} />}
      {shown && !(isPair && isPlaceOpened) && <ContentsPane key="contents" code={shown} opened={opened} />}
      {!shown && opened && <section class="pane pane-list" />}
      {!opened && (
        <Pane title="All places" name="Places" address="/places" note={overview && `${overview.places.length} places`} opened={null} shows={overview}>
          <ThingList things={overview?.places ?? []} dense={{ open: ({ code }) => placeAddress(code), date: 'counted' }} />
        </Pane>
      )}
    </>
  );
}

function Panel({ title, address, count, children }: { title: string; address: string; count?: number; children: ComponentChildren }) {
  return (
    <section class="panel">
      <header>
        <h2>
          <a href={address}>{title}</a>
        </h2>
        {count !== undefined && <b>{count}</b>}
      </header>
      {children}
    </section>
  );
}

function ListPanel({ list, count, most }: { list: Exclude<ListName, 'history'>; count: number; most: number }) {
  const { data } = useLive(() => api.list(list), [list]);
  return (
    <Panel title={LIST_TITLES[list]} address={listAddress(list)} count={count}>
      <ThingList things={data?.slice(0, most) ?? []} dense={{ open: ({ code }) => `/${code}?list=${list}` }} />
      {count > most && <a href={listAddress(list)}>Show all {count}</a>}
    </Panel>
  );
}

const ROW = 34;
const AROUND_ROWS = 130;
const rowsThatFit = () => Math.max(5, Math.min(18, Math.floor((innerHeight - 2 * AROUND_ROWS) / 2 / ROW)));

export function HomePane({ overview }: { overview: Overview | undefined }) {
  const { events } = useHistory();
  const most = rowsThatFit();
  const queue = countQueue(overview?.places ?? []);
  const [missing, low, ...others] = LIST_ORDER.filter((list) => list !== 'gone');
  const panel = (list: Exclude<ListName, 'history'> | undefined) =>
    list && overview && overview.lists[list] > 0 && (
      <ListPanel key={list} list={list} count={overview.lists[list]} most={most} />
    );
  return (
    <section class="pane pane-home" role="main" aria-label="Home">
      <PageTitle title="Home" />
      <h1 class="unseen">Home</h1>
      <div class="panels">
        {panel(missing)}
        {panel(low)}
        {queue.length > 0 && (
          <Panel title="Count next" address="/count" count={queue.length}>
            <ThingList things={queue.slice(0, most)} dense={{ open: ({ code }) => `/count/${code}`, date: 'counted' }} />
          </Panel>
        )}
        {events.length > 0 && (
          <Panel title="Recent activity" address="/history">
            <History events={events.slice(0, most)} open={(code) => `/${code}?list=history`} />
          </Panel>
        )}
        {others.map(panel)}
        {overview?.places.length === 0 && (
          <p class="empty">
            Start with the biggest place, such as your house. <a href="/new?as=location">Add a location</a>
          </p>
        )}
      </div>
    </section>
  );
}
