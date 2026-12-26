import '@fontsource/barlow-semi-condensed/latin-500.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import '@fontsource/barlow-semi-condensed/latin-700.css';
import './styles.css';
import { render } from 'preact';
import { isListOnly, longAddress, viewOf } from '../shared/addresses.js';
import { normalizeCode } from '../shared/codes.js';
import { LISTS } from '../shared/types.js';
import { Icon, type IconName } from './icons.js';
import { AccountPage } from './pages/account.js';
import { CountPage, CountQueuePage } from './pages/count.js';
import { EditPage, NewPage } from './pages/edit.js';
import { HistoryPage } from './pages/history.js';
import { HomePage } from './pages/home.js';
import { LabelsPage } from './pages/labels.js';
import { ListPage } from './pages/list.js';
import { MovePage } from './pages/move.js';
import { OrderFormPage } from './pages/order-form.js';
import { OrderPage } from './pages/order.js';
import { OrdersPage } from './pages/orders.js';
import { PlacesPage } from './pages/places.js';
import { PrinterPage } from './pages/printer.js';
import { ReceivePage } from './pages/receive.js';
import { ScanPage } from './pages/scan.js';
import { ScriptPage, ScriptsPage } from './pages/scripts.js';
import { StowPage, StowStartPage } from './pages/stow.js';
import { ThingPage } from './pages/thing.js';
import { TypePage, TypesPage } from './pages/types.js';
import { resumePrinting } from './printing/computer.js';
import { PrintCorner } from './printing/jobs.js';
import { watchReturns } from './returns.js';
import { useUrl } from './router.js';
import { useKeptPlace } from './wide/kept-place.js';
import { Beside, Desk, DeskEnd, layoutOf, panesOf } from './wide/desk.js';
import { useLayout } from './wide/use-wide.js';
import './wide/panes.css';

function Page({ url, showInside }: { url: URL; showInside: boolean }) {
  const [first = '', second = '', third = '', fourth = ''] = url.pathname.split('/').filter(Boolean);
  const code = normalizeCode(first);
  if (code && second === 'edit') return <EditPage key={code} code={code} />;
  if (code) return <ThingPage key={code} code={code} showInside={showInside} />;

  const target = normalizeCode(second);
  switch (first) {
    case '':
      return <HomePage query={url.searchParams.get('q') ?? ''} />;
    case 'places':
      return <PlacesPage />;
    case 'scan':
      return <ScanPage />;
    case 'move':
      return <MovePage from={url.searchParams.get('from')} />;
    case 'stow':
      return target ? <StowPage key={target} code={target} /> : <StowStartPage />;
    case 'count':
      return target ? <CountPage key={target} code={target} /> : <CountQueuePage />;
    case 'new':
      return <NewPage key={url.search} parent={url.searchParams.get('in')} offer={url.searchParams.get('as')} />;
    case 'orders': {
      const link = normalizeCode(url.searchParams.get('link') ?? '');
      if (!second) return <OrdersPage link={link} />;
      if (second === 'new') return <OrderFormPage key="new" id={null} />;
      const id = Number(second);
      if (third === 'edit') return <OrderFormPage key={id} id={id} />;
      if (third === 'receive') {
        const place = normalizeCode(url.searchParams.get('in') ?? '');
        return <ReceivePage key={fourth} id={id} lineId={Number(fourth)} place={place} />;
      }
      return <OrderPage key={id} id={id} link={link} />;
    }
    case 'account':
      return <AccountPage outcome={url.searchParams.get('login')} />;
    case 'labels':
      return <LabelsPage codes={url.searchParams.get('codes')} />;
    case 'printer':
      return <PrinterPage />;
    case 'scripts':
      return second ? <ScriptPage key={url.pathname + url.search} id={Number(second) || null} thing={url.searchParams.get('for')} /> : <ScriptsPage />;
    case 'history':
      return <HistoryPage />;
    case 'types':
      if (!second) return <TypesPage />;
      return <TypePage key={second} id={second === 'new' ? null : Number(second)} />;
    case 'list': {
      const list = LISTS.find((name) => name === second);
      if (list) return <ListPage key={list} list={list} />;
    }
  }
  return (
    <main>
      <h1>Nothing here</h1>
      <p>
        <a href="/">Go to search</a>
      </p>
    </main>
  );
}

const TABS: readonly (readonly [string, IconName, string])[] = [
  ['/', 'find', 'Find'],
  ['/places', 'places', 'Places'],
  ['/scan', 'scan', 'Scan'],
  ['/move', 'move', 'Move'],
  ['/count', 'count', 'Count'],
];

function App() {
  const url = useUrl();
  const layout = useLayout();
  const isWide = layout === 'wide';
  const isPair = layout === 'pair';
  const view = viewOf(url);
  useKeptPlace();
  const isShownBeside = isWide && view.name === 'place' && view.place === view.opened;
  const isCurrent = (path: string) => (path === '/' ? url.pathname === '/' : url.pathname.startsWith(path));
  return (
    <div class={isWide ? layoutOf(view) : isPair ? panesOf(view) : undefined}>
      {isWide && <Desk key="desk" url={url} />}
      {isPair && 'opened' in view && view.opened && <Beside key="beside" url={url} />}
      {!(isWide && isListOnly(view)) && <Page key="page" url={url} showInside={!isShownBeside} />}
      {(isWide || isPair) && <DeskEnd key="end" url={url} />}
      {!isWide && (
        <nav key="tabs" class="tabs" aria-label="Main">
          {TABS.map(([path, icon, label]) => (
            <a key={path} href={path} aria-current={isCurrent(path) ? 'page' : undefined}>
              <Icon name={icon} />
              {label}
            </a>
          ))}
        </nav>
      )}
      <PrintCorner key="corner" path={url.pathname} />
    </div>
  );
}

const long = longAddress(new URL(location.href));
if (long) history.replaceState(null, '', long);
resumePrinting();
watchReturns();
render(<App />, document.getElementById('app')!);
