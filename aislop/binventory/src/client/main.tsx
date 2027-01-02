import '@fontsource/barlow-semi-condensed/latin-400.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import '@fontsource/barlow-semi-condensed/latin-700.css';
import './styles.css';
import './standalone.js';
import { render, type ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { activityOf } from '../shared/activity.js';
import { filterOf, hasListBeside, isListOnly, markedAt, vendorOf, viewOf } from '../shared/addresses.js';
import { readAddressed } from '../shared/codes.js';
import { LISTS } from '../shared/types.js';
import { Reloads } from './app-controls.js';
import { joinCopiedTags } from './copied.js';
import { messageOf } from './hooks.js';
import { CatNews, Pet, useCat } from './cat.js';
import { HintOutbox, HintPage, HintScanner, HintStatus } from './hint-pass.js';
import { MovedNotice } from './moved.js';
import { PickListPage } from './pick-list.js';
import { PickListsPage } from './pick-lists.js';
import { resumePicks } from './pick-queue.js';
import { resumeReceiving, useDeliveries } from './receiving.js';
import { HouseholdPage, Households } from './pages/household.js';
import { AccountPage } from './pages/account.js';
import { CountPage, CountQueuePage } from './pages/count.js';
import { EditPage, NewPage } from './pages/edit.js';
import { HistoryPage } from './pages/history.js';
import { PacePage } from './pages/pace.js';
import { HomePage } from './pages/home.js';
import { LabelsPage } from './pages/labels.js';
import { ListPage } from './pages/list.js';
import { LoansPage } from './pages/loans.js';
import { SuggestionsPage } from './suggestions.js';
import { MovePage } from './pages/move.js';
import { InvoicePage, PairPage } from './pages/invoice.js';
import { OrderFormPage } from './pages/order-form.js';
import { OrderPage } from './pages/order.js';
import { OrdersPage } from './pages/orders.js';
import { PlacesPage } from './pages/places.js';
import { PrinterPage } from './pages/printer.js';
import { ZebraPage } from './printing/zebras.js';
import { ReceivePage } from './pages/receive.js';
import { FlowPage } from './pages/flow.js';
import { ScanPage } from './pages/scan.js';
import { ScriptPage, ScriptsPage } from './pages/scripts.js';
import { StowPage } from './pages/stow.js';
import { ThingPage } from './pages/thing.js';
import { EditTypePage, TypePage, TypesPage } from './pages/types.js';
import { AttributesPage } from './pages/attributes.js';
import { resumePrinting } from './printing/computer.js';
import { PrintCorner } from './printing/jobs.js';
import { watchReturns, type Connection } from './returns.js';
import { ReturnChecksPage } from './return-checks.js';
import { ConnectPage } from './pages/assistants.js';
import { loadPart } from './parts.js';
import { currentVisit, restoreTab, useUrl } from './router.js';
import { loadVisited, useOnce } from './server.js';
import { Tabs } from './tabs.js';
import { TagsPage } from './tags.js';
import { PendingPage } from './ui.js';
import { useKeptPlace } from './wide/kept-place.js';
import { Beside, Desk, DeskEnd, layoutOf, panesOf } from './wide/desk.js';
import { useLayout } from './wide/use-wide.js';
import { isForWriters, useMayWrite, WritersOnly } from './rights.js';
import './wide/panes.css';
import './utilities.css';

function Page({ url, showInside, offline, more }: { url: URL; showInside: boolean; offline: boolean; more: HTMLLIElement | null }) {
  const [first = '', second = '', third = '', fourth = ''] = url.pathname.split('/').filter(Boolean);
  const code = readAddressed(first);
  if (!useMayWrite() && isForWriters(url.pathname)) return <WritersOnly />;
  if (code && second === 'edit') return <EditPage key={code} code={code} />;
  if (code) return <ThingPage key={code} code={code} showInside={showInside} marked={markedAt(url)} more={more} />;

  const target = readAddressed(second);
  switch (first) {
    case '':
      return <HomePage query={url.searchParams.get('q') ?? ''} scanned={url.searchParams.has('scanned')} />;
    case 'places':
      return <PlacesPage filter={filterOf(url)} />;
    case 'picks':
      return second ? <PickListPage key={second} id={Number(second)} /> : <PickListsPage />;
    case 'scan':
      return second === 'hints' ? <HintScanner /> : <ScanPage />;
    case 'hint':
      return target ? <HintPage key={target} code={target} offline={offline} /> : <HintOutbox />;
    case 'hints':
      return <HintOutbox />;
    case 'move':
      return <MovePage from={url.searchParams.get('from')} />;
    case 'stow':
      return <StowPage code={target} compartment={url.searchParams.get('compartment')} />;
    case 'count':
      return target ? <CountPage key={target} code={target} /> : <CountQueuePage />;
    case 'new':
      return <NewPage key={url.search} parent={url.searchParams.get('in')} offer={url.searchParams.get('as')}
        scanned={url.searchParams.get(url.searchParams.has('pairing') ? 'q' : 'serial') ?? ''} />;
    case 'return-checks':
      return <ReturnChecksPage />;
    case 'orders': {
      const link = readAddressed(url.searchParams.get('link') ?? '');
      if (!second) return <OrdersPage link={link} />;
      if (second === 'new') return <OrderFormPage key="new" id={null} />;
      if (second === 'invoices' && third) {
        if (fourth === 'new') return <OrderFormPage key={third} id={null} paper={third} />;
        if (fourth) return <PairPage key={url.pathname} paper={third} id={Number(fourth)} />;
        return <InvoicePage key={third} paper={third} />;
      }
      const id = Number(second);
      if (third === 'edit') return <OrderFormPage key={id} id={id} />;
      if (third === 'receive') {
        if (!fourth) return <FlowPage key={id} id={id} />;
        const place = readAddressed(url.searchParams.get('in') ?? '');
        return <ReceivePage key={fourth} id={id} lineId={Number(fourth)} place={place} />;
      }
      return <OrderPage key={id} id={id} link={link} />;
    }
    case 'account':
      if (second === 'household') return <HouseholdPage outcome={url.searchParams.get('sign-in')} />;
      return <AccountPage outcome={url.searchParams.get('login')} />;
    case 'labels':
      return <LabelsPage codes={url.searchParams.get('codes')} around={url.searchParams.get('in')} />;
    case 'printer':
      return second === 'zebra' ? <ZebraPage /> : <PrinterPage />;
    case 'scripts':
      return second ? <ScriptPage key={url.pathname + url.search} id={Number(second) || null} thing={url.searchParams.get('for')} /> : <ScriptsPage />;
    case 'history':
      return <HistoryPage activity={activityOf(url.searchParams.get('activity'))} />;
    case 'cat':
      return <CatPage />;
    case 'pace':
      return <PacePage />;
    case 'loans':
      return <LoansPage />;
    case 'suggestions':
      return <SuggestionsPage />;
    case 'attributes':
      return <AttributesPage />;
    case 'tags':
      return <TagsPage tag={url.searchParams.get('tag')} query={url.searchParams.get('q') ?? ''} />;
    case 'types':
      if (!second) return <TypesPage url={url} vendor={vendorOf(url)} />;
      if (second === 'new') return <EditTypePage key="new" id={null} vendor={vendorOf(url) ?? ''} />;
      return third === 'edit' ? <EditTypePage key={second} id={Number(second)} /> : <TypePage key={second} id={Number(second)} />;
    case 'list': {
      const list = LISTS.find((name) => name === second);
      if (list) return <ListPage key={list} list={list} url={url} />;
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

function CatPage() {
  const { data, error } = useOnce(['cat'], () => loadPart(() => import('./pages/cat.js')));
  return data ? <data.CatPage /> : <PendingPage error={error} />;
}

function WithCat({ children }: { children: ComponentChildren }) {
  const state = useCat();
  return <Pet.Provider value={state}>{children}<CatNews /></Pet.Provider>;
}

function DeliveryStatus({ path }: { path: string }) {
  const deliveries = useDeliveries();
  return <>{[...deliveries].map(([id, { jobs, checks, failure }]) => {
    const href = `/orders/${id}/receive`;
    if (path === href) return null;
    return (
      <div key={id} role="status">
        <a class={failure || checks ? 'corner-warn' : 'corner-good'} href={href}>
          {failure ? `Delivery ${id} · ${jobs} not sent` : checks ? `Delivery ${id} · ${checks} to check` : `Saving delivery ${id} · ${jobs} pending`}
        </a>
      </div>
    );
  })}</>;
}

function App() {
  const [connection, setConnection] = useState<Connection>('online');
  const [update, setUpdate] = useState(false);
  const [more, setMore] = useState<HTMLLIElement | null>(null);
  useEffect(() => watchReturns(setUpdate, setConnection), []);
  const url = useUrl();
  useEffect(loadVisited, [currentVisit()]);
  const layout = useLayout();
  const isWide = layout === 'wide';
  const isPair = layout === 'pair';
  const view = viewOf(url);
  useKeptPlace();
  const isShownBeside = isWide && view.name === 'place' && view.place === view.opened;
  return (
    <div class={isWide ? layoutOf(view) : isPair ? panesOf(view) : undefined}>
      {isWide && <Desk key="desk" url={url} update={update} />}
      {isPair && hasListBeside(view) && <Beside key="beside" url={url} />}
      {!(isWide && isListOnly(view)) && <Page key="page" url={url} showInside={!isShownBeside} offline={connection === 'offline'} more={more} />}
      {(isWide || isPair) && <DeskEnd key="end" url={url} />}
      {!isWide && <Tabs key="tabs" url={url} update={update} setMore={'opened' in view && view.opened ? setMore : undefined} />}
      {connection !== 'online' && (
        <div class="connection-note" role="status">
          {connection !== 'offline' ? 'Live updates paused · Reconnecting…'
            : url.pathname.startsWith('/hint') ? 'Offline · Hints save on this device.'
            : url.pathname.startsWith('/picks/') ? 'Offline · Ticks save on this device.'
            : 'Offline · Stay here. Save when back online.'}
        </div>
      )}
      <PrintCorner key="corner" path={url.pathname}>
        <MovedNotice />
        <HintStatus path={url.pathname} />
        <DeliveryStatus path={url.pathname} />
      </PrintCorner>
    </div>
  );
}

const root = document.getElementById('app')!;
const isService = !!document.documentElement.dataset['service'];
const restored = isService ? undefined : restoreTab();
if (restored) {
  location.replace(restored);
} else if (isService) {
  // Only the operator opens these pages, so nobody else loads them.
  loadPart(() => import('./pages/service.js')).then(
    ({ ServicePage }) => render(<Reloads><ServicePage /></Reloads>, root),
    (error: unknown) => render(<PendingPage error={messageOf(error)} />, root),
  );
} else if (location.pathname === '/connect') {
  render(<ConnectPage />, root);
} else {
  resumePrinting();
  resumePicks();
  resumeReceiving();
  joinCopiedTags();
  render(<Reloads><Households><WithCat><App /></WithCat></Households></Reloads>, root);
}
