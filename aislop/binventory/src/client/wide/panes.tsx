import type { ComponentChildren } from 'preact';
import { pieceLabel } from '../../shared/amazon.js';
import { isProductCode } from '../../shared/label-rules.js';
import { useEffect, useRef } from 'preact/hooks';
import type { Activity } from '../../shared/activity.js';
import { filterAddress, filterOf, listAddress, markedAt, placeAddress, type ListName } from '../../shared/addresses.js';
import { containsPairing } from '../../shared/pairing.js';
import { countQueue } from '../../shared/count.js';
import { isSame } from '../../shared/codes.js';
import { holderProblem } from '../../shared/move.js';
import { placedName } from '../../shared/names.js';
import { isGone, isShelf, isTier, isUsedUp, type List, type Overview, type Thing } from '../../shared/types.js';
import { BinDrawing } from '../slots.js';
import { AmmoCase } from '../ammo.js';
import { Compartments } from '../compartments.js';
import { Drawers } from '../drawers.js';
import { isFrame } from '../../shared/drawers.js';
import { DateHint } from '../date-hint.js';
import { searchKey, ThingPicker } from '../finder.js';
import { ago } from '../format.js';
import { SelectItems } from '../item-actions.js';
import { ActivityFilter, activityAddress, useHistory } from '../pages/history.js';
import { FirstPlace, HomeReminders, LIST_ORDER } from '../pages/home.js';
import { usePaged } from '../pages.js';
import { HintResults, useHintSearch } from '../hints.js';
import { LIST_TITLES } from '../pages/list.js';
import { LoanList } from '../pages/loans.js';
import { usePlaceFilter } from '../pages/places.js';
import { Share } from '../share.js';
import { addFromScan, navigate, searchLink } from '../router.js';
import { Drawings, drawsShelvesOf } from '../rack.js';
import { queries, useServer } from '../server.js';
import { History, Name, Path, Problem, ThingList, useTitle } from '../ui.js';
import { takeFocus } from './keys.js';
import { useRowOrder } from './order.js';
import { paneTitle, Tree } from './tree.js';
import { useLayout } from './use-wide.js';
import { ForWriters, mayWrite } from '../rights.js';

function PageTitle({ title }: { title: string }) {
  useTitle(title);
  return null;
}

interface PaneProps {
  title: ComponentChildren;
  name: string;
  address: string;
  share?: ComponentChildren;
  note?: ComponentChildren;
  above?: ComponentChildren;
  items?: Thing[] | undefined;
  total?: number | undefined;
  /** The code of the opened thing, undefined when the list has the page to itself. */
  opened: string | null | undefined;
  isMain?: boolean;
  /** What the rows were made from, undefined until it belongs to this address. */
  shows: unknown;
  children: ComponentChildren;
}

export function Pane({ title, name, address, share, note, above, items, total, opened, isMain = !opened, shows, children }: PaneProps) {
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
  const heading = <Title class={paneTitle}><a href={address}>{title}</a></Title>;
  return (
    <section class="pane pane-list" aria-label={name} role={isMain ? 'main' : undefined} ref={pane}>
      {isMain && <PageTitle title={name} />}
      <header class="pane-head">
        {above}
        {share ? <div class="share-head">{heading}{share}</div> : heading}
        {note && <small>{note}</small>}
        {opened !== undefined && <SelectItems things={items} total={total} />}
      </header>
      {children}
    </section>
  );
}

const things = (count: number) => `${count} ${count === 1 ? 'thing' : 'things'}`;
const counted = (place: Thing) => (place.lastCountedAt ? `counted ${ago(place.lastCountedAt)}` : 'never counted');

const LOOKS_LIKE_A_CODE = /^\S*\d\S*$/;

export function SearchPane({ query, opened, scanned }: { query: string; opened: string | null; scanned: boolean }) {
  const { rows: data, total, more, error } = usePaged(searchKey(query, scanned), queries.search({ text: query, scanned }));
  const { heading, rows } = useRowOrder('search', data);
  const results = rows?.some((thing) => thing.closeMatch) ? [...rows].sort((a, b) => Number(!!a.closeMatch) - Number(!!b.closeMatch)) : rows;
  const hints = useHintSearch(query);
  const note = <span role="status">{results && `${total} found`}</span>;
  return (
    <Pane title={`“${query}”`} name={`Search for ${query}`} address={searchLink(query, '/', scanned)} note={note} opened={opened} shows={results} items={results} total={total}>
      <Problem text={error} />
      {results && results.length > 0 && (
        <ThingList
          things={results}
          query={query}
          canTake
          dense={{ heading, open: ({ code }) => searchLink(query, `/${code}`, scanned), opened, lookInside: ({ code }) => placeAddress(code) }}
        />
      )}
      {more}
      {results && <HintResults {...hints} query={query} />}
      {results?.length === 0 && hints.hits?.length === 0 && (
        <div class="empty">
          <p>Nothing matches “{query}”.</p>
          <ForWriters><div class="buttons">
            {(pieceLabel(query) || LOOKS_LIKE_A_CODE.test(query)) && !containsPairing(query) && (
              <a class="button" href={addFromScan(query)}>
                {pieceLabel(query) ? 'Add this piece' : isProductCode(query) ? 'Add an item with this product number' : 'Add an item with this serial number'}
              </a>
            )}
            <a class="button" href="/new">
              Add an item
            </a>
          </div></ForWriters>
        </div>
      )}
    </Pane>
  );
}

export function LoansPane({ opened }: { opened: string | null }) {
  const { data, error } = useServer(queries.loans);
  return (
    <Pane title="Lent out" name="Lent out" address="/loans" opened={opened} shows={data}>
      <Problem text={error} />
      {data && <LoanList loans={data} opened={opened} />}
    </Pane>
  );
}

export function ListPane({ list, opened }: { list: List; opened: string | null }) {
  const { rows: items, total, more, error } = usePaged(list, queries.list(list));
  const { heading, rows: data } = useRowOrder(list, items);
  return (
    <Pane title={LIST_TITLES[list]} name={LIST_TITLES[list]} address={listAddress(list)} note={total !== undefined && things(total)} opened={opened} shows={data} items={data} total={total}>
      <Problem text={error} />
      {data && data.length > 0 && (
        <ThingList
          things={data}
          dense={{ heading, open: ({ code }) => `/${code}?list=${list}`, opened, lookInside: ({ code }) => placeAddress(code) }}
        />
      )}
      {data?.length === 0 && <p class="empty">Nothing here right now.</p>}
      {more}
    </Pane>
  );
}

export function HistoryPane({ title = 'History', opened, activity = 'all' }: { title?: string; opened?: string | null; activity?: Activity }) {
  const { events, more, error, empty } = useHistory(activity);
  const filter = opened !== undefined && <ActivityFilter activity={activity} />;
  return (
    <Pane title={title} name={title} address={activityAddress(activity)} above={filter} opened={opened} isMain={opened === null} shows={events[0]}>
      <Problem text={error} />
      <History events={events} open={(code) => activityAddress(activity, code)} opened={opened ?? null} />
      {empty}
      {more}
    </Pane>
  );
}

export function QueuePane({ overview, opened }: { overview: Overview | undefined; opened: string | null }) {
  const queue = overview && countQueue(overview.places);
  return (
    <Pane title="Count a bin" name="Count" address="/count" note="Waited longest first" opened={opened} shows={queue?.length}>
      <ThingPicker
        camera={!opened}
        typeToFocus={false}
        label="Code or name of another bin"
        check={holderProblem}
        onPick={({ code }) => navigate(`/count/${code}`)}
      />
      {queue && queue.length > 0 && (
        <ThingList things={queue} dense={{ open: ({ code }) => `/count/${code}`, opened, date: 'counted' }} />
      )}
      {queue?.length === 0 && <p class="empty">Nothing to count yet. Stow something first.</p>}
    </Pane>
  );
}

interface ContentsPaneProps {
  code: string;
  opened: string | null | undefined;
  marked?: string | undefined;
}

export function ContentsPane({ code, opened, marked }: ContentsPaneProps) {
  const { data, error, reload } = useServer(queries.thing(code));
  const place = data?.thing;
  const isDrawn = place !== undefined && drawsShelvesOf(place, data?.racks);
  const loose = data?.contents.filter((inside) => !inside.slot && !inside.drawer && (!isDrawn || !isShelf(inside)));
  const { heading, rows: contents } = useRowOrder('inside', loose);
  const dense = { open: (thing: Thing) => `/${thing.code}?in=${code}`, opened: opened ?? null, lookInside: (thing: Thing) => placeAddress(thing.code) };
  const title = place && (
    <>
      {place.elevation && <b class="elevation">{place.elevation}</b>}
      <Name of={place} />
    </>
  );
  return (
    <Pane
      title={title ?? code}
      name={place?.name ?? code}
      address={placeAddress(code)}
      share={place && !isSame(place.id, opened) && <Share title={placedName(place)} path={`/${place.code}`} />}
      above={place && place.path.length > 0 && <Path path={place.path} links />}
      note={place && <>
        {isShelf(place) || place.split ? things(place.contentCount) : `${things(data.contents.length)}, ${counted(place)}`}
        {!isSame(place.id, opened) && <DateHint place={place} />}
      </>}
      opened={opened}
      isMain={false}
      shows={isSame(place?.id, code) ? data : undefined}
      items={contents}
    >
      <Problem text={error} />
      {place && <Drawings thing={place} racks={data.racks} marked={marked ?? opened ?? undefined} />}
      {place?.binLook === 'ammo' && <AmmoCase bin={place} />}
      {data && place?.split && <BinDrawing bin={place} contents={data.contents} inside={data.slotContents ?? []} marked={marked ?? opened ?? undefined} dense={dense} />}
      {data && place && isFrame(place) && <Drawers key={code} data={data} marked={marked ?? opened ?? undefined} refresh={reload} />}
      {data && place?.grid && <Compartments key={code} data={data} marked={marked ?? opened ?? undefined} refresh={reload} />}
      {place && (place.split || isFrame(place)) && contents && contents.length > 0 && <h2 class="loose-heading">{place.toolbox ? 'Top compartment' : 'Loose in the bin'}</h2>}
      {contents && contents.length > 0 && (
        <ThingList
          things={contents}
          showPath={false}
          canTake
          dense={{ ...dense, heading }}
        />
      )}
      {place && !isFrame(place) && !place.grid && data?.contents.length === 0 && <p class="empty">{data.hint ? 'No items recorded here.' : 'Nothing in here yet.'}</p>}
    </Pane>
  );
}

const listOf = (thing: Thing): ListName => {
  if (thing.loan) return 'loans';
  if (isGone(thing.state)) return 'gone';
  if (isUsedUp(thing)) return 'low';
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
  const { data: detail } = useServer({ ...queries.thing(item ?? ''), enabled: !!item });
  const found = detail?.thing;
  const isLoose = found && isSame(found.id, item) && (found.parent === null || isUsedUp(found));
  const shown = place ?? (isSame(found?.id, item) && !isLoose ? (found?.path.at(-1)?.code ?? null) : null);
  const isPair = useLayout() === 'pair';
  const isPlaceOpened = shown !== null && shown === opened;

  useEffect(() => {
    if (isLoose) {
      navigate(`${url.pathname}?list=${listOf(found)}`, { replace: true });
    }
  }, [found]);

  return (
    <>
      {(!isPair || isPlaceOpened) && <Tree places={overview?.places ?? []} current={shown} />}
      {shown && !(isPair && isPlaceOpened) && <ContentsPane key={shown} code={shown} opened={opened} marked={markedAt(url)} />}
      {!shown && opened && <section class="pane pane-list" />}
      {!opened && <AllPlaces overview={overview} filter={filterOf(url)} />}
    </>
  );
}

function AllPlaces({ overview, filter }: { overview: Overview | undefined; filter: string }) {
  const places = overview?.places;
  const { input, matches, hidden } = usePlaceFilter(overview, filter);
  const all = matches ?? places?.filter((each) => !isTier(each));
  const count = all && `${all.length} ${all.length === 1 ? 'place' : 'places'}`;
  return (
    <Pane title="All places" name="Places" address={filterAddress('/places', filter)} note={count} above={input} opened={null} shows={places}>
      {hidden && <div class="px-4">{hidden}</div>}
      {matches?.length === 0 ? <p class="empty" role="status">No matching places.</p> : (
        <ThingList things={all ?? []} searchResult={!!matches} dense={{ open: ({ code }) => placeAddress(code), date: 'counted' }} />
      )}
    </Pane>
  );
}

function Panel({ title, address, count, children }: { title: string; address: string; count?: number; children: ComponentChildren }) {
  return (
    <section class="panel @container/panel mt-0 mb-4 break-inside-avoid overflow-hidden rounded-md bg-surface">
      <header class="flex items-baseline justify-between px-4 pt-2 pb-[0.45rem]">
        <h2>
          <a class="no-underline hover:underline" href={address}>{title}</a>
        </h2>
        {count !== undefined && <b>{count}</b>}
      </header>
      {children}
    </section>
  );
}

function ListPanel({ list, count, most }: { list: List; count: number; most: number }) {
  const { data } = useServer(queries.list(list)(1));
  return (
    <Panel title={LIST_TITLES[list]} address={listAddress(list)} count={count}>
      <ThingList things={data?.rows.slice(0, most) ?? []} dense={{ open: ({ code }) => `/${code}?list=${list}` }} />
      {count > most && <a class="block border-t border-line px-4 py-2 text-sm" href={listAddress(list)}>Show all {count}</a>}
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
  const [missing, low, ...others] = LIST_ORDER.filter((list) => list !== 'gone' && list !== 'dates');
  const panel = (list: List | undefined) =>
    list && overview && overview.lists[list] > 0 && (
      <ListPanel key={list} list={list} count={overview.lists[list]} most={most} />
    );
  return (
    <section class="pane p-4 [&>.home-reminders]:mt-0 [&>.home-reminders]:mb-4" role="main" aria-label="Home">
      <PageTitle title="Home" />
      <h1 class="unseen">Home</h1>
      <HomeReminders overview={overview} />
      <div class="columns-[30rem] gap-x-4">
        {panel(missing)}
        {panel(low)}
        {queue.length > 0 && (
          <Panel title="Count next" address="/count" count={overview?.home?.toCount ?? queue.length}>
            <ThingList things={queue.slice(0, most)} dense={{ open: ({ code }) => `/count/${code}`, date: 'counted' }} />
          </Panel>
        )}
        {events.length > 0 && (
          <Panel title="Recent activity" address="/history">
            <History events={events.slice(0, most)} open={(code) => `/${code}?list=history`} />
          </Panel>
        )}
        {others.map(panel)}
        {overview?.empty ? <FirstPlace /> : overview && !(overview.home?.hasPlaces ?? overview.places.length) && (
          <p class="empty">
            {mayWrite() ? <>Start with the biggest place, such as your house. <a href="/new?as=location">Add a location</a></> : 'No places yet.'}
          </p>
        )}
      </div>
    </section>
  );
}
