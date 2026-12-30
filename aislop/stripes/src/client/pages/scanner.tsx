import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { messageOf } from '@aislop/frontend/events';
import { Actions, Badge, Facts, Panel } from '@aislop/frontend/parts';
import { isCradle } from '../../data/catalogue.js';
import { signaturePicture } from '../../imager/signature.js';
import { hex } from '../../protocol/bytes.js';
import { SIGNATURE } from '../../protocol/code-types.js';
import type { BeepWay, Scan, Scanner as Device } from '../../protocol/types.js';
import { Guide, Trouble } from '../guide.js';
import { chooseBeepWay, clearScans, fail, remember, useLab } from '../lab.js';
import { TraceButton } from '../trace.js';

/** Attributes beyond the identity that not every model has. */
const MORE = [541, 614, 616, 20008, 25000, 25002, 30012, 30013, 30016, 30021, 30042];
const CONTROLS = ['NUL', 'SOH', 'STX', 'ETX', 'EOT', 'ENQ', 'ACK', 'BEL', 'BS', 'TAB', 'LF', 'VT', 'FF', 'CR', 'SO', 'SI',
  'DLE', 'DC1', 'DC2', 'DC3', 'DC4', 'NAK', 'SYN', 'ETB', 'CAN', 'EM', 'SUB', 'ESC', 'FS', 'GS', 'RS', 'US'];
/** In these the group separator stands for FNC1. */
const GS1 = new Set([15, 48, 49, 50, 81, 84, 85, 86, 89, 97, 100, 101, 102]);

export function marked(text: string, codeType: number): (string | { mark: string })[] {
  return text.split(/([\x00-\x1f\x7f])/).flatMap((part, index): (string | { mark: string })[] => {
    if (index % 2 === 0) return part ? [part] : [];
    const code = part.charCodeAt(0);
    return [{ mark: code === 29 && GS1.has(codeType) ? 'FNC1' : CONTROLS[code] ?? 'DEL' }];
  });
}

export function group(scans: readonly Scan[]): { scan: Scan; count: number }[] {
  const groups = new Map<string, { scan: Scan; count: number }>();
  for (const scan of scans) {
    const key = `${scan.codeType}:${hex(scan.data)}`;
    const known = groups.get(key);
    if (known) known.count++;
    else groups.set(key, { scan, count: 1 });
  }
  return [...groups.values()];
}

export const link = (text: string) => /https?:\/\/[^\s\x00-\x1f\x7f]+/i.exec(text)?.[0];

const exported = (scans: readonly Scan[]) => scans.map(({ at, codeType, codeName, data, text }) =>
  ({ time: new Date(at).toISOString(), codeType, codeName, length: data.length, text, hex: hex(data) }));

export const toJson = (scans: readonly Scan[]) => JSON.stringify(exported(scans), null, 2);

/** A spreadsheet must not take the content of a barcode for a formula. */
const cell = (value: string | number) => {
  const plain = String(value);
  const safe = /^[=+\-@\t\r]/.test(plain) ? `'${plain}` : plain;
  return /[",\r\n]|^\s|\s$/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

export const toCsv = (scans: readonly Scan[]) =>
  [['time', 'codeType', 'codeName', 'length', 'text', 'hex'], ...exported(scans).map(row => Object.values(row))]
    .map(row => row.map(cell).join(',') + '\r\n').join('');

function save(name: string, content: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function Content({ scan, large }: { scan: Scan; large?: boolean }) {
  const picture = useMemo(() => {
    try {
      return signaturePicture(scan);
    } catch {
      return undefined;
    }
  }, [scan]);
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!picture) return;
    const made = URL.createObjectURL(new Blob([picture.data as Uint8Array<ArrayBuffer>], { type: `image/${picture.format}` }));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [picture]);
  if (picture) {
    return picture.format === 'tiff'
      ? <Actions><button onClick={() => save('signature.tiff', picture.data as Uint8Array<ArrayBuffer>, 'image/tiff')}>Save TIFF</button></Actions>
      : <img class="max-h-[16rem] max-w-full justify-self-start rounded-sm bg-white" src={url} alt="Signature" />;
  }
  return <p class={`overflow-auto font-mono wrap-anywhere whitespace-pre-wrap ${large ? 'max-h-[16rem] text-2xl' : 'max-h-[8rem] text-sm'}`}>
    {marked(scan.text, scan.codeType).map((part, index) => typeof part === 'string' ? part : <span key={index} class="mx-[0.1em] inline-block rounded-sm bg-label px-[0.3em] align-[0.1em] text-[0.7em] font-bold text-on-label">{part.mark}</span>)}
  </p>;
}

function dump(data: Uint8Array): string {
  const lines = [];
  for (let at = 0; at < data.length; at += 8) {
    const row = data.subarray(at, at + 8);
    const chars = [...row].map(byte => byte >= 32 && byte < 127 ? String.fromCharCode(byte) : '.').join('');
    lines.push(`${at.toString(16).padStart(4, '0')}  ${hex(row, ' ').padEnd(23)}  ${chars}`);
  }
  return lines.join('\n');
}

function Entry({ scan, count, large }: { scan: Scan; count: number; large?: boolean }) {
  const [bytes, setBytes] = useState(false);
  const [copied, setCopied] = useState(false);
  const url = scan.codeType === SIGNATURE ? undefined : link(scan.text);
  const copy = () => navigator.clipboard.writeText(scan.text).then(() => setCopied(true), fail);
  return <article class="grid min-w-0 grid-cols-1 gap-2">
    <header class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <b>{scan.codeName}</b>
      {count > 1 && <Badge aria-label={`Scanned ${count} times`}>×{count}</Badge>}
      <small class="ml-auto"><time dateTime={new Date(scan.at).toISOString()}>{new Date(scan.at).toLocaleTimeString()}</time> · {scan.data.length} B</small>
    </header>
    <Content scan={scan} large={large} />
    <Actions>
      {scan.codeType !== SIGNATURE && <button onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>}
      <button aria-pressed={bytes} onClick={() => setBytes(!bytes)}>Bytes</button>
      {url && <a class="button" href={url} target="_blank" rel="noopener noreferrer">Open link</a>}
    </Actions>
    {bytes && <pre class="m-0 max-h-[14rem] overflow-auto rounded-md bg-ground p-2 text-xs">{dump(scan.data)}</pre>}
  </article>;
}

function Scans({ scans }: { scans: readonly Scan[] }) {
  const [search, setSearch] = useState('');
  const groups = group(scans);
  const sought = search.trim().toLowerCase();
  const shown = sought ? groups.filter(({ scan }) => `${scan.codeName}\n${scan.text}`.toLowerCase().includes(sought)) : groups;
  const clear = () => { if (confirm(`Clear ${scans.length} scans?`)) clearScans(); };
  return <Panel class="order-3">
    <h2>Scans</h2>
    <input type="search" aria-label="Search scans" placeholder="Search" value={search} onInput={event => setSearch(event.currentTarget.value)} />
    <Actions>
      <button disabled={!scans.length} onClick={() => save('scans.csv', toCsv(scans), 'text/csv')}>CSV</button>
      <button disabled={!scans.length} onClick={() => save('scans.json', toJson(scans), 'application/json')}>JSON</button>
      <button disabled={!scans.length} onClick={clear}>Clear</button>
    </Actions>
    <ul class="divide-y divide-line">{shown.map(({ scan, count }) => <li key={`${scan.codeType}:${hex(scan.data)}`} class="min-w-0 py-3 last:pb-0"><Entry key={scan.at} scan={scan} count={count} /></li>)}</ul>
    {!shown.length && <small>{scans.length ? 'No match' : 'No scans yet'}</small>}
  </Panel>;
}

/** Kept outside the component: the scanner stays as it was set when another page is open. */
const switched = new WeakMap<Device, { aim: boolean; reading: boolean }>();

const WAYS: Record<BeepWay, string> = { action: 'One beep', wide: 'Two beeps', report: 'Three beeps' };
const COUNT: Record<BeepWay, number> = { action: 0, wide: 1, report: 2 };

/** A scanner can accept a sound and stay quiet, so only the person knows which way works. Each way has its own number of beeps. */
function Beeps({ scanner }: { scanner: Device }) {
  const [answer, setAnswer] = useState<{ way?: BeepWay; text: string; bad?: boolean }>();
  const [open, setOpen] = useState(false);
  const send = async (way?: BeepWay) => {
    setAnswer(undefined);
    try {
      await (way ? scanner.beep(way, COUNT[way]) : scanner.action(6000, 0));
      setAnswer({ way, text: 'Accepted' });
    } catch (error) {
      setAnswer({ way, text: messageOf(error), bad: true });
    }
  };
  const said = answer && <span class={answer.bad ? 'font-semibold text-warn' : 'text-quiet'} role="status">{answer.text}</span>;
  return <>
    <Actions>
      <button disabled={!scanner.can.manage && !scanner.beepWays.length} onClick={() => void send()}>Beep</button>
      {scanner.beepWays.length > 1 && <button aria-expanded={open} onClick={() => setOpen(!open)}>No sound?</button>}
      {!answer?.way && said}
    </Actions>
    {open && <ul class="grid gap-2">
      {scanner.beepWays.map(way => <li key={way} class="flex flex-wrap items-center gap-2">
        <button onClick={() => void send(way)}>{WAYS[way]}</button>
        <button aria-pressed={scanner.beepWay === way} onClick={() => chooseBeepWay(way)}>{scanner.beepWay === way ? 'In use' : 'I heard it'}</button>
        {answer?.way === way && said}
      </li>)}
    </ul>}
  </>;
}

function Controls({ scanner }: { scanner: Device }) {
  const [now, setNow] = useState(() => switched.get(scanner) ?? { aim: false, reading: true });
  const can = scanner.can.control;
  const flip = async (key: 'aim' | 'reading') => {
    const on = !now[key];
    try {
      await (key === 'aim' ? scanner.aim(on) : scanner.enable(on));
      const next = { ...(switched.get(scanner) ?? now), [key]: on };
      switched.set(scanner, next);
      setNow(next);
    } catch (error) {
      fail(error);
    }
  };
  const [held, setHeld] = useState(false);
  const hold = (on: boolean) => {
    if (on === held) return;
    setHeld(on);
    scanner.trigger(on).catch(error => {
      setHeld(false);
      fail(error);
    });
  };
  const key = (event: KeyboardEvent, on: boolean) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    if (!event.repeat) hold(on);
  };
  return <Panel class="order-2">
    <h2>Controls</h2>
    <Actions>
      <button class="touch-none select-none" disabled={!can} aria-pressed={held}
        onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); hold(true); }}
        onPointerUp={() => hold(false)} onPointerCancel={() => hold(false)} onBlur={() => hold(false)}
        onKeyDown={event => key(event, true)} onKeyUp={event => key(event, false)}
        onContextMenu={event => event.preventDefault()}>Hold to trigger</button>
      <button disabled={!can} aria-pressed={now.aim} onClick={() => void flip('aim')}>Aim</button>
      <button disabled={!can} aria-pressed={now.reading} onClick={() => void flip('reading')}>Reading {now.reading ? 'on' : 'off'}</button>
      <TraceButton />
    </Actions>
    <Beeps scanner={scanner} />
  </Panel>;
}

function Identity({ scanner }: { scanner: Device }) {
  const { attributes } = useLab();
  const [revealed, reveal] = useState<readonly string[]>([]);
  useEffect(() => {
    if (scanner.can.manage) scanner.getAttributes(MORE).then(found => remember(found.values()), fail);
  }, [scanner]);
  const value = (id: number) => attributes.get(id)?.value;
  const string = (id: number) => String(value(id) ?? '').trim();
  const model = string(533);
  const unit = (id: number, sign: string) => typeof value(id) === 'number' ? `${value(id) as number}${sign}` : '';
  const address = value(541);
  const secrets: [string, string][] = [
    ['Serial number', string(534)],
    ['Bluetooth address', Array.isArray(address) ? address.map(byte => byte.toString(16).padStart(2, '0')).join(':') : ''],
  ];
  const state = [
    value(25002) === 1 ? 'Charging' : value(30042) === 1 ? 'Full' : value(25002) === 0 ? 'Not charging' : '',
    value(25000) === 1 ? 'in cradle' : value(25000) === 0 ? 'out of cradle' : '',
  ].filter(Boolean).join(', ');
  const facts: [string, string][] = [
    ['Model', model || scanner.name],
    ['Made on', string(535)],
    ['First programmed', string(614)],
    ['Configuration', string(616)],
    ['Firmware', string(20004)],
    ['Decoder', string(20008)],
    ['Battery', unit(30012, ' %')],
    ['Power', state],
    ['Battery health', unit(30013, ' %')],
    ['Temperature', unit(30016, ' °C')],
    ['Charge cycles', unit(30021, '')],
    ['Protocol', scanner.protocol.toUpperCase()],
  ];
  return <Panel class="order-4">
    <h2>{isCradle(model) ? 'Cradle' : 'Device'}</h2>
    <Facts facts={[
      ...facts.filter(([, fact]) => fact),
      ...secrets.filter(([, secret]) => secret).map(([name, secret]): [string, ComponentChildren] => [name,
        revealed.includes(name) ? secret : <button aria-label={`Show ${name}`} onClick={() => reveal([...revealed, name])}>Show</button>]),
    ]} />
  </Panel>;
}

export function Scanner() {
  const { scanner, scans } = useLab();
  if (!scanner) {
    return <div class="grid grid-cols-1 gap-4">
      <Guide />
      {scans.length > 0 && <Scans scans={scans} />}
    </div>;
  }
  const newest = scans[0];
  return <div class="grid grid-cols-1 gap-4">
    <div class="grid grid-cols-1 gap-4 wide:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] wide:grid-rows-[auto_1fr] wide:items-start">
      <Panel class="order-1" aria-live="polite">
        {newest ? <Entry key={newest.at} scan={newest} count={group(scans)[0]!.count} large /> : <p class="py-8 text-center font-condensed text-3xl font-bold text-quiet">Scan a code</p>}
      </Panel>
      <Scans scans={scans} />
      <div class="contents wide:col-start-2 wide:row-span-2 wide:row-start-1 wide:grid wide:gap-4">
        <Controls key={scanner.name} scanner={scanner} />
        <Identity scanner={scanner} />
        {!scanner.can.manage && <div class="order-5"><Trouble /></div>}
      </div>
    </div>
  </div>;
}
