import { render, type ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Glyph } from '@aislop/frontend/icons';
import { widths128 } from '../barcode/code128.js';
import { hex } from '../protocol/bytes.js';
import { In, SnapiScanner, VENDOR } from '../protocol/snapi.js';
import { Secrets, Trace } from '../protocol/trace.js';
import { Refused, type Attribute, type BulkLink, type HidLink, type Scan } from '../protocol/types.js';
import { askForUsb, openBulk, openHid, supported } from '../protocol/web.js';
import { devices, inTime, lookBehind, message, NAMES, read, readEverything, type Context, type Mark, type Reading } from '../probe/checks.js';
import { collections, hex4, isSnapi, modeName, openHint, UDEV, usbLayout, type Collection } from '../probe/device.js';
import { exportJson, STATES, type Found } from '../probe/record.js';
import { Barcode } from './barcode.js';
import './styles.css';
import './probe.css';

const trace = new Trace();
const secrets = new Secrets();
const found: Found = {
  browser: { agent: navigator.userAgent, platform: navigator.platform, supported: supported() },
  hid: [], usb: [], serial: [], readings: {}, watched: {}, actions: [], scans: [], pictures: [], errors: [],
};

const LONG = '0123456789'.repeat(7).slice(0, 64);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const MARKS: Record<Mark, [string, string]> = { ok: ['✓', 'Passed'], fail: ['✗', 'Failed'], skip: ['–', 'Not there'] };

function Line({ state, name, children }: { state: Mark; name: string; children?: ComponentChildren }) {
  const [sign, said] = MARKS[state];
  return <li class={`check ${state}`}>
    <span class="mark" role="img" aria-label={said}>{sign}</span>
    <span class="name">{name}</span>
    {children && <span class="detail">{children}</span>}
  </li>;
}

const shown = ({ value }: Attribute) => Array.isArray(value) ? value.join(' ') : String(value);

/** A Code 128 of digit pairs, half as wide as the usual set, so that a long one still fits a screen. */
function LongCode({ digits }: { digits: string }) {
  const widths = widths128([105, ...digits.match(/../g)!.map(Number)]);
  const width = widths.reduce((sum, one) => sum + one, 20);
  let at = 10;
  const path = widths.map((one, index) => {
    const bar = index % 2 ? '' : `M${at} 0h${one}v80h-${one}z`;
    at += one;
    return bar;
  }).join('');
  return <svg class="barcode long" viewBox={`0 -6 ${width} 92`} width={width * 2} role="img" aria-label={`Barcode of ${digits.length} digits`} shape-rendering="crispEdges">
    <rect y="-6" width={width} height="92" fill="#fff" />
    <path d={path} fill="#000" />
  </svg>;
}

interface Picked { name: string; productId: number; snapi: boolean; collections: Collection[] }

function Device({ device }: { device: Picked }) {
  const list = (items: Collection[]) => <ul class="tree">{items.map((one, index) => <li key={index}>
    <b>Usage {hex4(one.usagePage)}:{hex4(one.usage)}</b>
    {(['input', 'output', 'feature'] as const).map(kind => one[kind].length > 0 &&
      <div key={kind}>{kind}: {one[kind].map(({ id, bytes }) => `0x${id.toString(16).padStart(2, '0')} (${bytes} B)`).join(', ')}</div>)}
    {one.children.length > 0 && list(one.children)}
  </li>)}</ul>;
  return <div class="device">
    <ul><Line state={device.snapi ? 'ok' : 'fail'} name={`05e0:${hex4(device.productId)} ${modeName(device.productId)}`}>{device.name}{device.snapi && device.productId !== 0x1900 ? ', has the SNAPI reports' : ''}</Line></ul>
    <details><summary>Reports</summary>{list(device.collections)}</details>
  </div>;
}

function App() {
  const [, setTick] = useState(0);
  const changed = () => setTick(tick => tick + 1);
  const [busy, setBusy] = useState('');
  const [chosen, setChosen] = useState<Picked[]>();
  const [problem, setProblem] = useState<{ text: string; code?: string }>();
  const [current, setCurrent] = useState<string>(STATES[0]);
  const [progress, setProgress] = useState<[number, number]>();
  const [scans, setScans] = useState<Scan[]>([]);
  const [picture, setPicture] = useState<string>();
  const [file, setFile] = useState<string>();
  const [copied, setCopied] = useState(false);
  const context = useRef<Context | null>(null);
  const [connected, setConnected] = useState(false);
  const step = useRef('');
  const bulk = useRef<{ transfers: { endpoint: number; bytes: number; start: string }[]; came: () => void } | null>(null);
  const reading = found.readings[current];
  const off = busy !== '' || !connected;

  const failed = (what: string, error: unknown) => {
    found.errors.push(`${what}: ${message(error)}`);
    trace.note(`${what}: ${message(error)}`);
  };

  /** One thing at a time. Anything new makes an earlier export stale. */
  const run = async (name: string, work: () => Promise<void>) => {
    setBusy(name);
    setFile(undefined);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      failed(name, error);
      setProblem({ text: message(error) });
    } finally {
      setBusy('');
      changed();
    }
  };

  const readAs = async (name: string) => {
    const at = context.current;
    if (!at) return;
    const next: Reading = { at: new Date().toISOString(), checks: [] };
    found.readings[name] = next;
    setCurrent(name);
    trace.note(`Reading: ${name}`);
    await read(at, next);
  };

  const release = async () => {
    const at = context.current;
    context.current = null;
    setConnected(false);
    await at?.scanner.close().catch(() => {});
  };

  const open = async (device: HIDDevice) => {
    let link: HidLink;
    try {
      link = trace.wrap(await openHid(device));
    } catch (error) {
      failed('Open', error);
      setProblem({ text: `Could not open: ${message(error)}` });
      const hint = openHint(navigator.userAgent);
      if (hint) setProblem({ text: `Could not open: ${message(error)}. ${hint.text}`, code: hint.code });
      return;
    }
    const scanner = new SnapiScanner(link);
    scanner.on('scan', scan => {
      const counters = trace.lines.filter(line => line.way === 'in' && line.id === In.longScan).at(-1);
      found.scans.push({
        step: step.current, codeType: scan.codeType, codeName: scan.codeName, length: scan.data.length,
        ...(scan.data.length > 30 && counters?.data && { counters: hex(counters.data.subarray(0, 4), ' ') }),
      });
      setFile(undefined);
      setScans(all => [scan, ...all].slice(0, 5));
    });
    scanner.on('fault', error => { failed('Fault', error); changed(); });
    scanner.on('close', () => {
      trace.note('Disconnected');
      if (context.current?.scanner !== scanner) return;
      context.current = null;
      setConnected(false);
      setProblem({ text: 'Disconnected' });
    });
    context.current = { scanner, link, trace, secrets, changed };
    setConnected(true);
    await readAs(current);
  };

  const connect = () => run('Connect', async () => {
    await release();
    const all = await navigator.hid.requestDevice({ filters: [{ vendorId: VENDOR }] });
    const picked = all.map(device => {
      const tree = collections(device.collections);
      return { device, name: device.productName, productId: device.productId, snapi: isSnapi(tree), collections: tree };
    });
    found.hid = picked.map(({ device: _device, ...rest }) => ({ ...rest, mode: modeName(rest.productId) }));
    setChosen(picked);
    if ('usb' in navigator) found.usb = (await navigator.usb.getDevices()).filter(device => device.vendorId === VENDOR).map(usbLayout);
    for (const { serialNumber } of found.usb as { serialNumber: string }[]) secrets.add(serialNumber);
    const snapi = picked.find(one => one.snapi);
    if (snapi) await open(snapi.device);
  });

  const serial = () => run('Serial port', async () => {
    const port = await navigator.serial.requestPort({ filters: [{ usbVendorId: VENDOR }] });
    const { usbVendorId = 0, usbProductId = 0 } = port.getInfo();
    found.serial.push({ vendorId: hex4(usbVendorId), productId: hex4(usbProductId) });
  });

  const everything = () => run('Read everything', async () => {
    const at = context.current;
    const target = found.readings[current];
    if (!at || !target) return;
    try {
      await readEverything(at, target, (done, all) => setProgress([done, all]));
    } finally {
      setProgress(undefined);
    }
  });

  const behind = () => run('Look behind the cradle', async () => {
    const at = context.current;
    const target = found.readings[current];
    if (at && target) await lookBehind(at, target);
  });

  const action = (name: string, work: (scanner: SnapiScanner) => Promise<void>) => run(name, async () => {
    const at = context.current;
    if (!at) return;
    trace.note(name);
    try {
      await work(at.scanner);
      found.actions.push({ name, result: 'done' });
    } catch (error) {
      found.actions.push({ name, result: message(error) });
      throw error;
    }
  });

  const held = async (on: () => Promise<void>, off: () => Promise<void>, ms: number) => {
    await on();
    try {
      await sleep(ms);
    } finally {
      await off();
    }
  };

  const things: { name: string; start?: () => void; code?: ComponentChildren }[] = [
    { name: 'One beep', start: () => void action('One beep', scanner => scanner.beep('action', 0)) },
    { name: 'Two beeps', start: () => void action('Two beeps', scanner => scanner.beep('wide', 1)) },
    { name: 'Three beeps', start: () => void action('Three beeps', scanner => scanner.beep('report', 2)) },
    { name: 'Green light', start: () => void action('Green light', scanner => held(() => scanner.action(6000, 43), () => scanner.action(6000, 42), 2000)) },
    { name: 'Red light', start: () => void action('Red light', scanner => held(() => scanner.action(6000, 47), () => scanner.action(6000, 48), 2000)) },
    { name: 'Aim, 2 s', start: () => void action('Aim, 2 s', scanner => held(() => scanner.aim(true), () => scanner.aim(false), 2000)) },
    { name: 'Trigger, 3 s', start: () => void action('Trigger, 3 s', scanner => held(() => scanner.trigger(true), () => scanner.trigger(false), 3000)) },
    { name: 'Scan a code' },
    { name: 'Scan this long code', code: <LongCode digits={LONG} /> },
  ];

  const answer = (name: string, value: 'did' | 'did not') => {
    found.watched[name] = value;
    setFile(undefined);
    changed();
  };

  useEffect(() => {
    step.current = busy || (things.find(thing => !found.watched[thing.name] && !thing.start)?.name ?? '');
  });

  const tryPicture = () => run('Try a picture', async () => {
    const result: Record<string, unknown> = { at: new Date().toISOString() };
    found.pictures.push(result);
    setPicture(undefined);
    const note = async (name: string, work: () => Promise<void>) => {
      try {
        await work();
        result[name] = 'done';
      } catch (error) {
        result[name] = error instanceof Refused ? `refused, status ${error.status}` : message(error);
      }
    };
    let device: USBDevice | undefined;
    await note('usb', async () => { device = await askForUsb(); });
    if (!device) return;
    secrets.add(device.serialNumber ?? '');
    const layout = usbLayout(device);
    found.usb = [layout];
    changed();
    const at = context.current;
    if (!at) return;
    const { scanner } = at;
    if (!bulk.current) {
      const state = { transfers: [] as { endpoint: number; bytes: number; start: string }[], came: () => {} };
      await note('open', async () => {
        const link = await openBulk(device!);
        const watched: BulkLink = {
          async read(endpoint) {
            const data = await link.read(endpoint).catch((error: unknown) => {
              bulk.current = null;
              throw error;
            });
            state.transfers.push({ endpoint, bytes: data.length, start: hex(data.subarray(0, 8), ' ') });
            state.came();
            return data;
          },
          close: () => link.close(),
        };
        scanner.attachPictures(watched);
        bulk.current = state;
      });
      if (!bulk.current) {
        const hint = openHint(navigator.userAgent);
        if (hint) setProblem(hint);
        return;
      }
    }
    const state = bulk.current;
    state.transfers.length = 0;
    const stop = scanner.on('picture', ({ format, header, data }) => {
      Object.assign(result, { picture: { format, bytes: data.length, header: header.slice() } });
      setPicture(URL.createObjectURL(new Blob([data.slice()], { type: `image/${format}` })));
      state.came();
    });
    try {
      trace.note('Picture');
      await note('image mode', () => scanner.mode('image'));
      const first = new Promise<void>(resolve => { state.came = resolve; });
      await note('trigger', () => scanner.trigger(true));
      await inTime(first, 'picture', 8000).catch(() => {});
      for (let waited = 0; waited < 8000 && state.transfers.length && !result.picture; waited += 200) await sleep(200);
    } finally {
      await note('release', () => scanner.trigger(false));
      await note('barcode mode', () => scanner.mode('barcode'));
      stop();
      result.transfers = state.transfers.slice(0, 50);
      result.received = state.transfers.reduce((sum, one) => sum + one.bytes, 0);
    }
  });

  useEffect(() => {
    const gone = () => { bulk.current = null; };
    if ('usb' in navigator) navigator.usb.addEventListener('disconnect', gone);
    return () => { if ('usb' in navigator) navigator.usb.removeEventListener('disconnect', gone); };
  }, []);
  useEffect(() => { if (!connected) bulk.current = null; }, [connected]);

  const show = () => {
    setCopied(false);
    setFile(exportJson(found, trace, secrets));
  };
  const download = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([file!], { type: 'application/json' }));
    link.download = 'stripes-probe.json';
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const copy = () => navigator.clipboard.writeText(file!).then(() => setCopied(true), error => setProblem({ text: message(error) }));

  const snapi = chosen?.some(one => one.snapi);
  const silent = reading?.checks.find(one => one.name === 'Begin management')?.state === 'fail';
  const seen = reading ? devices(reading) : [];
  const cradleOnly = seen.some(one => one.kind === 'Cradle') && !seen.some(one => one.kind === 'Scanner');
  const pictureRuns = found.pictures as Record<string, unknown>[];
  const lastRun = pictureRuns.at(-1);

  return <>
    <header class="top">
      <span class="wordmark">stripes</span>
      <b>probe</b>
    </header>
    <main class="page">
      <section class="panel">
        <h2>1. Browser and device</h2>
        <ul>
          {Object.entries(found.browser.supported).map(([name, yes]) => <Line key={name} state={yes ? 'ok' : 'fail'} name={`Web${name === 'hid' ? 'HID' : name === 'usb' ? 'USB' : ' Serial'}`} />)}
        </ul>
        <small class="wrap">{found.browser.agent} · {found.browser.platform}</small>
        {!snapi && <div class="codes">
          <h3>Switch to SNAPI with imaging</h3>
          <Barcode text="SXUAH20009" setting />
          <p>A new scanner is a keyboard, which Chrome does not list. After this code it stops typing.</p>
          <details><summary>Back to USB keyboard</summary><Barcode text="SXUAH20003" setting /></details>
        </div>}
        <button class="main big" disabled={busy !== '' || !found.browser.supported.hid} onClick={() => void connect()}>Connect</button>
        {chosen?.length === 0 && <>
          <ul><Line state="fail" name="No device chosen" /></ul>
          <p>Nothing listed? A cradle that only charges does not show up.</p>
        </>}
        {chosen?.map((device, index) => <Device key={index} device={device} />)}
        {found.browser.supported.serial && <button disabled={busy !== ''} onClick={() => void serial()}>Look for a serial port</button>}
        {(found.serial as { vendorId: string; productId: string }[]).map((port, index) => <p key={index}>Serial port {port.vendorId}:{port.productId}</p>)}
        {/Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent) && <details><summary>udev rule</summary><pre>{UDEV}</pre></details>}
      </section>

      <section class="panel">
        <h2>2. Read-only checks</h2>
        <div class="states">
          {STATES.map(name => <button key={name} disabled={off} aria-pressed={name === current} onClick={() => void run(name, () => readAs(name))}>
            {found.readings[name] ? '✓ ' : ''}{name}
          </button>)}
        </div>
        <div class="actions">
          <button class="main" disabled={off} onClick={() => void run(current, () => readAs(current))}>Read again</button>
          <button disabled={off || !reading?.ids?.length} onClick={() => void everything()}>Read everything</button>
          {cradleOnly && <button disabled={off} onClick={() => void behind()}>Look behind the cradle</button>}
        </div>
        {progress && <label class="progress"><progress value={progress[0]} max={progress[1]} />{progress[0]} of {progress[1]}</label>}
        {silent && <p class="warn">No answer. Is the scanner out of the cradle, asleep or out of range?</p>}
        {cradleOnly && <p class="warn">The cradle answered, the scanner did not.</p>}
        {reading && <ul>
          {reading.checks.map(check => <Line key={check.name} state={check.state} name={check.name}>
            {check.attribute ? shown(check.attribute) : check.detail}
          </Line>)}
          {seen.map(one => <Line key={one.id} state="ok" name={`${one.kind} ${one.model}`}>attribute {one.id}</Line>)}
        </ul>}
        {reading?.everything && reading.everything.length > 0 && <details>
          <summary>All attributes</summary>
          <dl class="facts">{reading.everything.map(one => <div key={one.id}><dt>{one.id} {NAMES[one.id]}</dt><dd>{shown(one)}</dd></div>)}</dl>
        </details>}
      </section>

      <section class="panel">
        <h2>3. Watch the scanner</h2>
        <ul class="things">
          {things.map(thing => <li key={thing.name}>
            {thing.start ? <button class="big" disabled={off} onClick={thing.start}>{thing.name}</button> : <h3>{thing.name}</h3>}
            {thing.code}
            <div class="answers">
              {(['did', 'did not'] as const).map(value => <button key={value} class={value === 'did' ? 'yes' : 'no'} disabled={!connected} aria-pressed={found.watched[thing.name] === value} onClick={() => answer(thing.name, value)}>
                {value === 'did' ? 'It did' : 'It did not'}
              </button>)}
            </div>
          </li>)}
        </ul>
        {scans.length > 0 && <ul class="scans">{scans.map(scan => <li key={scan.at}><b>{scan.codeName}</b>, {scan.data.length} bytes<div class="mono">{scan.text}</div></li>)}</ul>}
        {found.scans.some(one => one.counters) && <p>Long scan counters: <span class="mono">{found.scans.filter(one => one.counters).at(-1)!.counters}</span></p>}
        <button class="big" disabled={busy !== '' || !found.browser.supported.usb} onClick={() => void tryPicture()}>Try a picture</button>
        {lastRun && <ul>
          {['usb', 'open', 'image mode', 'trigger', 'release', 'barcode mode'].filter(name => name in lastRun).map(name =>
            <Line key={name} state={lastRun[name] === 'done' ? 'ok' : 'fail'} name={name}>{lastRun[name] === 'done' ? undefined : String(lastRun[name])}</Line>)}
          {'received' in lastRun && <Line state={lastRun.received ? 'ok' : 'skip'} name="Received">{Number(lastRun.received)} bytes</Line>}
        </ul>}
        {picture && <img class="picture" src={picture} alt="Picture from the scanner" />}
        {found.usb.length > 0 && <details><summary>USB interfaces</summary><pre>{JSON.stringify(secrets.clean(found.usb), null, 1)}</pre></details>}
      </section>

      <section class="panel">
        <h2>Export</h2>
        <button class="big" disabled={busy !== ''} onClick={show}>Show export</button>
        {file && <>
          <div class="actions">
            <button class="main" onClick={download}>Download</button>
            <button onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
          <pre class="export" tabIndex={0}>{file}</pre>
        </>}
      </section>
      {busy && <p class="busy" role="status">{busy}…</p>}
      {problem && !busy && <div class="fault" role="alert">
        <div>{problem.text}{problem.code && <pre>{problem.code}</pre>}</div>
        <button aria-label="Dismiss" onClick={() => setProblem(undefined)}><Glyph path="M6 6l12 12M18 6 6 18" /></button>
      </div>}
    </main>
  </>;
}

render(<App />, document.getElementById('app')!);
