import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Glyph, paths } from '@aislop/frontend/icons';
import { Actions, Badge } from '@aislop/frontend/parts';
import { connect, connectSerial, disconnect, forgive, simulate, useLab } from './lab.js';
import { Codes } from './pages/codes.js';
import { Extras } from './pages/extras.js';
import { Imager } from './pages/imager.js';
import { Probe } from './pages/probe.js';
import { Scanner } from './pages/scanner.js';
import { Settings } from './pages/settings.js';
import { Fault } from './parts.js';
import { useRoute } from './route.js';
import { TraceButton } from './trace.js';

const PAGES: Record<string, { name: string; icon: string; Page: ComponentType }> = {
  scanner: { name: 'Scanner', icon: 'M4 5v14M8 5v14M11 5v14M16 5v14M20 5v14', Page: Scanner },
  settings: { name: 'Settings', icon: 'M4 7h9M19 7h1M4 17h1M11 17h9M13 4v6h6V4zM5 14v6h6v-6z', Page: Settings },
  imager: { name: 'Imager', icon: 'M3 7h4l2-3h6l2 3h4v13H3zM8 13a4 4 0 1 0 8 0 4 4 0 0 0-8 0', Page: Imager },
  codes: { name: 'Codes', icon: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h3v3h-3zM20 14v6h-6', Page: Codes },
  extras: { name: 'Extras', icon: 'M9 18V6l10-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM19 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z', Page: Extras },
  probe: { name: 'Probe', icon: 'M3 12h4l3-8 4 16 3-8h4', Page: Probe },
};

const connection = 'flex min-w-0 items-center gap-2 max-phone:[&_button]:px-3';

function Connection() {
  const { scanner, busy, attributes } = useLab();
  if (!scanner) {
    return <div class={connection}>
      <button class="main" disabled={busy} onClick={() => void connect()}>Connect</button>
      <button disabled={busy || !('serial' in navigator)} onClick={() => void connectSerial()}>Serial</button>
      <button disabled={busy} onClick={() => void simulate()}>Simulate</button>
    </div>;
  }
  return <div class={connection}>
    <span class="size-3 shrink-0 rounded-full bg-good" />
    <span class="flex min-w-0 flex-wrap items-center justify-end gap-x-2 wrap-anywhere">
      <b class="max-phone:text-sm">{String(attributes.get(533)?.value ?? scanner.name).trim()}</b>
      {scanner.simulated && <Badge>Simulated</Badge>}
    </span>
    <button onClick={() => void disconnect()}>Disconnect</button>
  </div>;
}

/** Loaded only once a simulated scanner is connected. */
function Simulated() {
  const [Panel, setPanel] = useState<ComponentType>();
  useEffect(() => void import('../sim/bench.js').then(({ Bench }) => setPanel(() => Bench)), []);
  return Panel ? <Panel /> : null;
}

export function App() {
  const [first = ''] = useRoute();
  const { scanner, error, remedy } = useLab();
  const current = first in PAGES ? first : 'scanner';
  const { name, Page } = PAGES[current]!;
  return <>
    <header class="sticky top-0 z-5 flex items-center justify-between gap-4 border-b border-line bg-surface px-4 py-2 print:hidden wide:-ml-(--side)">
      <a class="wordmark" href="#scanner">stripes</a>
      <Connection />
    </header>
    <nav class="fixed inset-x-0 bottom-0 z-6 flex border-t border-line bg-surface pb-[env(safe-area-inset-bottom,0px)] font-condensed print:hidden wide:top-(--head) wide:right-auto wide:w-(--side) wide:flex-col wide:border-t-0 wide:border-r wide:px-2 wide:py-4">
      {Object.entries(PAGES).map(([key, { name, icon }]) =>
        <a key={key} href={`#${key}`} aria-current={key === current ? 'page' : undefined}
          class="grid h-(--bar) flex-1 content-center justify-items-center gap-0.5 border-t-4 border-transparent font-semibold text-quiet no-underline aria-[current]:border-label aria-[current]:text-ink wide:flex wide:h-touch wide:flex-none wide:items-center wide:gap-3 wide:border-t-0 wide:border-l-4 wide:px-3"><Glyph path={icon} />{name}</a>)}
    </nav>
    <main class="page mx-auto grid max-w-[72rem] grid-cols-1 gap-4 px-4 pt-5 pb-8">
      {error && <Fault role="alert"><div class="min-w-0 wrap-anywhere">{error}{remedy && <pre class="my-2 whitespace-pre-wrap">{remedy}</pre>}</div><Actions><TraceButton scans={current === 'imager'} /><button class="w-touch p-0" aria-label="Dismiss" onClick={forgive}><Glyph path={paths.close} /></button></Actions></Fault>}
      <h1 class="print:hidden">{name}</h1>
      <Page />
    </main>
    {scanner?.simulated && <Simulated />}
  </>;
}
