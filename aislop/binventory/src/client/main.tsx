import '@fontsource/barlow-semi-condensed/latin-500.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import '@fontsource/barlow-semi-condensed/latin-700.css';
import './styles.css';
import { render } from 'preact';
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
import { PlacesPage } from './pages/places.js';
import { ScanPage } from './pages/scan.js';
import { StowPage, StowStartPage } from './pages/stow.js';
import { ThingPage } from './pages/thing.js';
import { useUrl } from './router.js';

function Page({ url }: { url: URL }) {
  const [first = '', second = ''] = url.pathname.split('/').filter(Boolean);
  const code = normalizeCode(first);
  if (code) return second === 'edit' ? <EditPage key={code} code={code} /> : <ThingPage key={code} code={code} />;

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
    case 'account':
      return <AccountPage outcome={url.searchParams.get('login')} />;
    case 'labels':
      return <LabelsPage codes={url.searchParams.get('codes')} />;
    case 'history':
      return <HistoryPage />;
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
  const isCurrent = (path: string) => (path === '/' ? url.pathname === '/' : url.pathname.startsWith(path));
  return (
    <>
      <Page url={url} />
      <nav class="tabs" aria-label="Main">
        {TABS.map(([path, icon, label]) => (
          <a key={path} href={path} aria-current={isCurrent(path) ? 'page' : undefined}>
            <Icon name={icon} />
            {label}
          </a>
        ))}
      </nav>
    </>
  );
}

render(<App />, document.getElementById('app')!);
