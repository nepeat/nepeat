import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { Actions, Facts, Panel } from '@aislop/frontend/parts';
import { widths128 } from '../../barcode/code128.js';
import { devices, NAMES, type Mark } from '../../probe/checks.js';
import { hex4, UDEV, type Collection, type Picked } from '../../probe/device.js';
import { STATES } from '../../probe/record.js';
import { SnapiScanner } from '../../protocol/snapi.js';
import type { Attribute } from '../../protocol/types.js';
import { Barcode } from '../barcode.js';
import { ASKS_AGAIN, session, useLab } from '../lab.js';
import { TraceButton } from '../trace.js';
import { act, answer, behind, everything, held, readAs, serial, tryPicture, useProbe } from './probe-store.js';

const LONG = '0123456789'.repeat(7).slice(0, 64);
const MARKS: Record<Mark, [sign: string, said: string, look: string]> = {
  ok: ['✓', 'Passed', 'text-good'], fail: ['✗', 'Failed', 'text-bad'], skip: ['–', 'Not there', 'text-faint'],
};
const summary = 'min-h-touch cursor-pointer content-center';
const dumped = 'm-0 rounded-md bg-ground p-3 wrap-anywhere whitespace-pre-wrap';

function Line({ state, name, children }: { state: Mark; name: string; children?: ComponentChildren }) {
  const [sign, said, look] = MARKS[state];
  return <li class="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2 py-1 wrap-anywhere">
    <span class={`font-bold ${look}`} role="img" aria-label={said}>{sign}</span>
    <span>{name}</span>
    {children && <span class="col-start-2 text-quiet">{children}</span>}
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
  return <svg class="block h-auto w-full rounded-sm" viewBox={`0 -6 ${width} 92`} width={width * 2} role="img" aria-label={`Barcode of ${digits.length} digits`} shape-rendering="crispEdges">
    <rect y="-6" width={width} height="92" fill="#fff" />
    <path d={path} fill="#000" />
  </svg>;
}

const THINGS: { name: string; work?: (scanner: SnapiScanner) => Promise<void>; code?: ComponentChildren }[] = [
  { name: 'One beep', work: scanner => scanner.beep('action', 0) },
  { name: 'Two beeps', work: scanner => scanner.beep('wide', 1) },
  { name: 'Three beeps', work: scanner => scanner.beep('report', 2) },
  { name: 'Green light', work: scanner => held(() => scanner.action(6000, 43), () => scanner.action(6000, 42), 2000) },
  { name: 'Red light', work: scanner => held(() => scanner.action(6000, 47), () => scanner.action(6000, 48), 2000) },
  { name: 'Aim, 2 s', work: scanner => held(() => scanner.aim(true), () => scanner.aim(false), 2000) },
  { name: 'Trigger, 3 s', work: scanner => held(() => scanner.trigger(true), () => scanner.trigger(false), 3000) },
  { name: 'Scan a code' },
  { name: 'Scan this long code', code: <LongCode digits={LONG} /> },
];

function Device({ device }: { device: Picked }) {
  const list = (items: Collection[]) => <ul class="grid gap-2 [&_ul]:pl-4">{items.map((one, index) => <li key={index}>
    <b>Usage {hex4(one.usagePage)}:{hex4(one.usage)}</b>
    {(['input', 'output', 'feature'] as const).map(kind => one[kind].length > 0 &&
      <div key={kind}>{kind}: {one[kind].map(({ id, bytes }) => `0x${id.toString(16).padStart(2, '0')} (${bytes} B)`).join(', ')}</div>)}
    {one.children.length > 0 && list(one.children)}
  </li>)}</ul>;
  return <div class="min-w-0 wrap-anywhere">
    <ul><Line state={device.snapi ? 'ok' : 'fail'} name={`05e0:${hex4(device.productId)} ${device.mode}`}>{device.name}{device.snapi && device.productId !== 0x1900 ? ', has the SNAPI reports' : ''}</Line></ul>
    <details class="min-w-0"><summary class={summary}>Reports</summary>{list(device.collections)}</details>
  </div>;
}

export function Probe() {
  const { scanner, scans, unchosen, askPictures } = useLab();
  const { busy, current, progress, picture } = useProbe();
  const { found } = session();
  const reading = found.readings[current];
  const connected = scanner instanceof SnapiScanner;
  const off = busy !== '' || !connected;
  const results = Object.fromEntries(found.actions.map(({ name, result }) => [name, result]));

  useEffect(() => {
    const now = session();
    now.step = busy || (THINGS.find(({ name, work }) => !found.watched[name] && !work)?.name ?? '');
    return () => { now.step = ''; };
  });

  const silent = reading?.checks.find(one => one.name === 'Begin management')?.state === 'fail';
  const seen = reading ? devices(reading) : [];
  const cradleOnly = seen.some(one => one.kind === 'Cradle') && !seen.some(one => one.kind === 'Scanner');
  const lastRun = (found.pictures as Record<string, unknown>[]).at(-1);

  return <div class="grid max-w-[44rem] grid-cols-1 gap-4">
    <Panel>
      <h2>1. Browser and device</h2>
      <ul>
        {Object.entries(found.browser.supported).map(([name, yes]) => <Line key={name} state={yes ? 'ok' : 'fail'} name={`Web${name === 'hid' ? 'HID' : name === 'usb' ? 'USB' : ' Serial'}`} />)}
      </ul>
      <small class="wrap-anywhere">{found.browser.agent} · {found.browser.platform}</small>
      {!scanner && <div class="grid grid-cols-1 justify-items-start gap-2">
        <h3>Switch to SNAPI with imaging</h3>
        <Barcode text="SXUAH20009" setting />
        <p>A new scanner is a keyboard, which Chrome does not list. After this code it stops typing.</p>
        <details class="min-w-0"><summary class={summary}>Back to USB keyboard</summary><Barcode text="SXUAH20003" setting /></details>
      </div>}
      {unchosen && <>
        <ul><Line state="fail" name="No device chosen" /></ul>
        <p>Nothing listed? A cradle that only charges does not show up.</p>
      </>}
      {found.hid.map((device, index) => <Device key={index} device={device} />)}
      {found.browser.supported.serial && <button disabled={busy !== ''} onClick={() => void serial()}>Look for a serial port</button>}
      {(found.serial as { vendorId: string; productId: string }[]).map((port, index) => <p key={index}>Serial port {port.vendorId}:{port.productId}</p>)}
      {/Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent) && <details class="min-w-0"><summary class={summary}>udev rule</summary><pre class={dumped}>{UDEV}</pre></details>}
    </Panel>

    <Panel>
      <h2>2. Read-only checks</h2>
      <div class="grid grid-cols-2 gap-2">
        {STATES.map(name => <button key={name} disabled={off} aria-pressed={name === current} onClick={() => void readAs(name)}>
          {found.readings[name] ? '✓ ' : ''}{name}
        </button>)}
      </div>
      <Actions>
        <button class="main" disabled={off} onClick={() => void readAs(current)}>Read again</button>
        <button disabled={off || !reading?.ids?.length} onClick={() => void everything()}>Read everything</button>
        {cradleOnly && <button disabled={off} onClick={() => void behind()}>Look behind the cradle</button>}
      </Actions>
      {progress && <label class="flex items-center gap-3"><progress class="min-w-0 flex-1" value={progress[0]} max={progress[1]} />{progress[0]} of {progress[1]}</label>}
      {silent && <p class="font-semibold text-warn">No answer. Is the scanner out of the cradle, asleep or out of range?</p>}
      {cradleOnly && <p class="font-semibold text-warn">The cradle answered, the scanner did not.</p>}
      {reading && <ul>
        {reading.checks.map(check => <Line key={check.name} state={check.state} name={check.name}>
          {check.attribute ? shown(check.attribute) : check.detail}
        </Line>)}
        {seen.map(one => <Line key={one.id} state="ok" name={`${one.kind} ${one.model}`}>attribute {one.id}</Line>)}
      </ul>}
      {reading?.everything && reading.everything.length > 0 && <details class="min-w-0">
        <summary class={summary}>All attributes</summary>
        <Facts facts={reading.everything.map(one => [`${one.id} ${NAMES[one.id] ?? ''}`, shown(one)])} />
      </details>}
    </Panel>

    <Panel>
      <h2>3. Watch the scanner</h2>
      <ul class="grid gap-5">
        {THINGS.map(thing => <li key={thing.name} class="grid grid-cols-1 gap-2">
          {thing.work ? <button class="min-h-[3.5rem]" disabled={off} onClick={() => void act(thing.name, thing.work!)}>{thing.name}</button> : <h3>{thing.name}</h3>}
          {thing.code}
          {results[thing.name] && results[thing.name] !== 'done' && <p class="font-semibold text-warn" role="status">{results[thing.name]}</p>}
          <div class="grid grid-cols-2 gap-2">
            {(['did', 'did not'] as const).map(value => <button key={value} class={value === 'did' ? 'aria-pressed:bg-good aria-pressed:text-surface' : 'aria-pressed:bg-bad aria-pressed:text-surface'} disabled={!connected} aria-pressed={found.watched[thing.name] === value} onClick={() => answer(thing.name, value)}>
              {value === 'did' ? 'It did' : 'It did not'}
            </button>)}
          </div>
        </li>)}
      </ul>
      {scans.length > 0 && <ul class="wrap-anywhere">{scans.slice(0, 5).map(scan => <li key={scan.at}><b>{scan.codeName}</b>, {scan.data.length} bytes<div class="font-mono text-sm">{scan.text}</div></li>)}</ul>}
      {found.scans.some(one => one.counters) && <p>Long scan counters: <span class="font-mono text-sm">{found.scans.filter(one => one.counters).at(-1)!.counters}</span></p>}
      <button class="min-h-[3.5rem]" disabled={busy !== '' || !found.browser.supported.usb} onClick={() => void tryPicture()}>Try a picture</button>
      {askPictures && scanner && <small>{ASKS_AGAIN}</small>}
      {lastRun && <ul>
        {['usb', 'open', 'image mode', 'trigger', 'release', 'barcode mode'].filter(name => name in lastRun).map(name =>
          <Line key={name} state={lastRun[name] === 'done' ? 'ok' : 'fail'} name={name}>{lastRun[name] === 'done' ? undefined : String(lastRun[name])}</Line>)}
        {'received' in lastRun && <Line state={lastRun.received ? 'ok' : 'skip'} name="Received">{Number(lastRun.received)} bytes</Line>}
      </ul>}
      {picture && <img class="h-auto max-w-full justify-self-start" src={picture} alt="Picture from the scanner" />}
      {found.usb.length > 0 && <details class="min-w-0"><summary class={summary}>USB interfaces</summary><pre class={dumped}>{JSON.stringify(found.usb, null, 1)}</pre></details>}
    </Panel>

    <Panel>
      <h2>4. Export</h2>
      <Actions><TraceButton always /></Actions>
    </Panel>
    {busy && <p class="sticky bottom-3 justify-self-center rounded-full bg-ink px-4 py-2 font-semibold text-ground" role="status">{busy}…</p>}
  </div>;
}
