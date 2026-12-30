import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Glyph } from '@aislop/frontend/icons';
import { connect, connectSerial, disconnect, forgive, simulate, useLab } from './lab.js';
import { Codes } from './pages/codes.js';
import { Extras } from './pages/extras.js';
import { Imager } from './pages/imager.js';
import { Probe } from './pages/probe.js';
import { Scanner } from './pages/scanner.js';
import { Settings } from './pages/settings.js';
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

function Connection() {
  const { scanner, busy, attributes } = useLab();
  if (!scanner) {
    return <div class="connection">
      <button class="main" disabled={busy} onClick={() => void connect()}>Connect</button>
      <button disabled={busy || !('serial' in navigator)} onClick={() => void connectSerial()}>Serial</button>
      <button disabled={busy} onClick={() => void simulate()}>Simulate</button>
    </div>;
  }
  return <div class="connection">
    <span class="lamp" />
    <span class="who">
      <b>{String(attributes.get(533)?.value ?? scanner.name).trim()}</b>
      {scanner.simulated && <span class="badge">Simulated</span>}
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
    <header class="top">
      <a class="wordmark" href="#scanner">stripes</a>
      <Connection />
    </header>
    <nav class="tabs">
      {Object.entries(PAGES).map(([key, { name, icon }]) =>
        <a key={key} href={`#${key}`} aria-current={key === current ? 'page' : undefined}><Glyph path={icon} />{name}</a>)}
    </nav>
    <main class="page">
      {error && <div class="fault" role="alert"><div>{error}{remedy && <pre>{remedy}</pre>}</div><span class="actions"><TraceButton scans={current === 'imager'} /><button aria-label="Dismiss" onClick={forgive}><Glyph path="M6 6l12 12M18 6 6 18" /></button></span></div>}
      <h1>{name}</h1>
      <Page />
    </main>
    {scanner?.simulated && <Simulated />}
  </>;
}
