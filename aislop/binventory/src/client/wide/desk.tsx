import { useRef } from 'preact/hooks';
import { activityOf } from '../../shared/activity.js';
import { hasListBeside, isListOnly, listAddress, placeAt, viewOf, type View } from '../../shared/addresses.js';
import type { Overview } from '../../shared/types.js';
import { adminAddress } from '../account-storage.js';
import { BackButton, UpdateButton } from '../app-controls.js';
import { useStandalone } from './use-wide.js';
import { queries, useServer } from '../server.js';
import { Icon, type IconName } from '../icons.js';
import { CurrentHousehold, HouseholdList } from '../pages/household.js';
import { LIST_ORDER } from '../pages/home.js';
import { CatLink } from '../cat.js';
import { ListPage, LIST_TITLES } from '../pages/list.js';
import { Problem } from '../ui.js';
import { closeOpened, useKeys } from './keys.js';
import { ContentsPane, HistoryPane, HomePane, ListPane, LoansPane, PlacePanes, QueuePane, SearchPane } from './panes.js';
import { SearchField } from './search.js';
import { TypePanes } from './type-panes.js';
import { ForWriters, isForWriters, useMayWrite } from '../rights.js';
import './wide.css';

const NAVIGATION: readonly (readonly [string, IconName, string])[] = [
  ['/', 'home', 'Home'],
  ['/places', 'places', 'Places'],
  ['/scan', 'scan', 'Scan'],
  ['/move', 'move', 'Move'],
  ['/stow', 'stow', 'Stow'],
  ['/count', 'count', 'Count'],
  ['/picks', 'picks', 'Pick lists'],
  ['/orders', 'orders', 'Orders'],
  ['/types', 'types', 'Types'],
  ['/attributes', 'attributes', 'Attributes'],
  ['/labels', 'labels', 'Print labels'],
  ['/scripts', 'scripts', 'Barcode scripts'],
  ['/history', 'history', 'History'],
  ['/account', 'account', 'Account'],
  ...(adminAddress ? [[adminAddress, 'admin', 'Admin'] as const] : []),
];

/** The columns next to the navigation. */
export function layoutOf(view: View): string {
  if (view.name === 'work' || view.name === 'page') return `desk desk-${view.name}`;
  if (view.name === 'place' || view.name === 'types') return view.opened ? 'desk desk-place' : 'desk desk-places';
  return isListOnly(view) ? 'desk desk-list' : `desk desk-${view.name === 'queue' ? 'queue' : 'split'}`;
}

function currentAddress(url: URL, view: View): string {
  if (view.name === 'list') return listAddress(view.list);
  if (view.name === 'place') return '/places';
  if (view.name === 'search') return '';
  return `/${url.pathname.split('/')[1] ?? ''}`;
}

function Side({ current, overview }: { current: string; overview: Overview | undefined }) {
  const writes = useMayWrite();
  const mark = (address: string) => (address === current ? 'page' : undefined);
  return (
    <aside class="side">
      <div class="cat-brand">
        <a class="wordmark" href="/">binventory</a>
        <CatLink />
      </div>
      <nav aria-label="Main">
        <HouseholdList />
        {NAVIGATION.filter(([address]) => writes || !isForWriters(address)).map(([address, icon, label]) => (
          <a key={address} href={address} target={address === adminAddress ? '_self' : undefined} aria-current={mark(address)}>
            <Icon name={icon} />
            {label}
          </a>
        ))}
      </nav>
      <nav aria-label="Lists">
        <a href="/tags" aria-current={mark('/tags')}>Tags</a>
        {!!overview?.suggestions && (
          <a href="/suggestions" aria-current={mark('/suggestions')}>
            <span>Suggestions</span>
            <b>{overview.suggestions}</b>
          </a>
        )}
        <a href="/loans" aria-current={mark('/loans')}>
          <span>Lent out</span>
          {overview && <b>{overview.loans ?? 0}</b>}
        </a>
        {LIST_ORDER.map((list) => (
          <a key={list} href={listAddress(list)} aria-current={mark(listAddress(list))}>
            <span>{LIST_TITLES[list]}</span>
            {overview && <b>{overview.lists[list] ?? 0}{list === 'dates' && ' past'}</b>}
          </a>
        ))}
      </nav>
    </aside>
  );
}

function List({ url, view, overview }: { url: URL; view: View; overview: Overview | undefined }) {
  switch (view.name) {
    case 'home':
      return <HomePane overview={overview} />;
    case 'search':
      return <SearchPane key={view.query} query={view.query} opened={view.opened} scanned={url.searchParams.has('scanned')} />;
    case 'list':
      if (view.list === 'history') {
        const activity = activityOf(url.searchParams.get('activity'));
        return <HistoryPane activity={activity} opened={view.opened} />;
      }
      if (view.list === 'loans') return <LoansPane opened={view.opened} />;
      if (view.list === 'dates' && !view.opened) return <ListPage list={view.list} url={url} />;
      return <ListPane key={view.list} list={view.list} opened={view.opened} />;
    case 'queue':
      return <QueuePane overview={overview} opened={view.opened} />;
    case 'place':
      return <PlacePanes url={url} overview={overview} place={view.place} opened={view.opened} />;
    case 'types':
      return <TypePanes url={url} vendor={view.vendor} opened={view.opened} />;
  }
  return null;
}

/** All places are a lot, so they are loaded only where they are shown. Until they are there, those from the last time stay. */
function useOverview(view: View) {
  const showsPlaces = view.name === 'place' || view.name === 'queue';
  const { data, error } = useServer(showsPlaces ? queries.overview : queries.home, true);
  const whole = useRef<Overview>(undefined);
  if (data && !data.home) whole.current = data;
  return { overview: data, listed: showsPlaces ? whole.current : data, error };
}

/** Everything that stays around the page on a wide screen, in front of it. */
export function Desk({ url, update }: { url: URL; update: boolean }) {
  const installed = useStandalone();
  const view = viewOf(url);
  const search = useRef<HTMLInputElement>(null);
  const { overview, listed, error } = useOverview(view);
  useKeys(search);
  const place = placeAt(url);
  return (
    <>
      <Side current={currentAddress(url, view)} overview={overview} />
      <header class="bar">
        <BackButton />
        <CurrentHousehold />
        <SearchField url={url} field={search} />
        <Problem text={error} />
        {(update || installed) && <UpdateButton available={update} />}
        <ForWriters><a class="button primary" href={place ? `/new?in=${place}` : '/new'}>
          <Icon name="add" />
          Add
        </a></ForWriters>
      </header>
      <List url={url} view={view} overview={listed} />
    </>
  );
}

/** Next to the page where two panes fit: the list or tree that the opened thing belongs to. */
export function Beside({ url }: { url: URL }) {
  const view = viewOf(url);
  return <List url={url} view={view} overview={useOverview(view).listed} />;
}

/** The page has one half of the screen when something stands next to it, or all of it. */
export function panesOf(view: View): string {
  if (view.name === 'work') return 'panes panes-work';
  if (hasListBeside(view)) return 'panes';
  return isListOnly(view) ? 'alone-list' : 'alone-page';
}

/** What stands behind the page: the results of the work done on it, or a way to close it. */
export function DeskEnd({ url }: { url: URL }) {
  const view = viewOf(url);
  if (view.name === 'work') {
    return view.place ? <ContentsPane key={view.place} code={view.place} opened={undefined} /> : <HistoryPane title="Recent activity" />;
  }
  if (!('opened' in view) || !view.opened || (view.name === 'place' && view.place === view.opened)) return null;
  return (
    <button type="button" class="close" onClick={closeOpened}>
      <Icon name="close" label="Close" />
    </button>
  );
}
