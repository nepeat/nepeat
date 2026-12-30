import { useEffect, useMemo, useState } from 'preact/hooks';
import { messageOf } from '@aislop/frontend/events';
import { isCradle } from '../../data/catalogue.js';
import { signaturePicture } from '../../imager/signature.js';
import { hex } from '../../protocol/bytes.js';
import { SIGNATURE } from '../../protocol/code-types.js';
import type { BeepWay, Scan, Scanner as Device } from '../../protocol/types.js';
import { Guide, Trouble } from '../guide.js';
import { chooseBeepWay, clearScans, fail, remember, useLab } from '../lab.js';
import { TraceButton } from '../trace.js';
import './scanner.css';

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

function Content({ scan }: { scan: Scan }) {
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
      ? <div class="actions"><button onClick={() => save('signature.tiff', picture.data as Uint8Array<ArrayBuffer>, 'image/tiff')}>Save TIFF</button></div>
      : <img class="signature" src={url} alt="Signature" />;
  }
  return <p class="content mono">
    {marked(scan.text, scan.codeType).map((part, index) => typeof part === 'string' ? part : <span key={index} class="mark">{part.mark}</span>)}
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

function Entry({ scan, count }: { scan: Scan; count: number }) {
  const [bytes, setBytes] = useState(false);
  const [copied, setCopied] = useState(false);
  const url = scan.codeType === SIGNATURE ? undefined : link(scan.text);
  const copy = () => navigator.clipboard.writeText(scan.text).then(() => setCopied(true), fail);
  return <article class="scan">
    <header>
      <b>{scan.codeName}</b>
      {count > 1 && <span class="badge" aria-label={`Scanned ${count} times`}>×{count}</span>}
      <small><time dateTime={new Date(scan.at).toISOString()}>{new Date(scan.at).toLocaleTimeString()}</time> · {scan.data.length} B</small>
    </header>
    <Content scan={scan} />
    <div class="actions">
      {scan.codeType !== SIGNATURE && <button onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>}
      <button aria-pressed={bytes} onClick={() => setBytes(!bytes)}>Bytes</button>
      {url && <a class="button" href={url} target="_blank" rel="noopener noreferrer">Open link</a>}
    </div>
    {bytes && <pre>{dump(scan.data)}</pre>}
  </article>;
}

function Scans({ scans }: { scans: readonly Scan[] }) {
  const [search, setSearch] = useState('');
  const groups = group(scans);
  const sought = search.trim().toLowerCase();
  const shown = sought ? groups.filter(({ scan }) => `${scan.codeName}\n${scan.text}`.toLowerCase().includes(sought)) : groups;
  const clear = () => { if (confirm(`Clear ${scans.length} scans?`)) clearScans(); };
  return <section class="panel scans">
    <h2>Scans</h2>
    <input type="search" aria-label="Search scans" placeholder="Search" value={search} onInput={event => setSearch(event.currentTarget.value)} />
    <div class="actions">
      <button disabled={!scans.length} onClick={() => save('scans.csv', toCsv(scans), 'text/csv')}>CSV</button>
      <button disabled={!scans.length} onClick={() => save('scans.json', toJson(scans), 'application/json')}>JSON</button>
      <button disabled={!scans.length} onClick={clear}>Clear</button>
    </div>
    <ul>{shown.map(({ scan, count }) => <li key={`${scan.codeType}:${hex(scan.data)}`}><Entry key={scan.at} scan={scan} count={count} /></li>)}</ul>
    {!shown.length && <small>{scans.length ? 'No match' : 'No scans yet'}</small>}
  </section>;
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
  const said = answer && <span class={answer.bad ? 'caution' : 'quiet'} role="status">{answer.text}</span>;
  return <>
    <div class="actions">
      <button disabled={!scanner.can.manage && !scanner.beepWays.length} onClick={() => void send()}>Beep</button>
      {scanner.beepWays.length > 1 && <button aria-expanded={open} onClick={() => setOpen(!open)}>No sound?</button>}
      {!answer?.way && said}
    </div>
    {open && <ul class="beeps">
      {scanner.beepWays.map(way => <li key={way} class="actions">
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
  return <section class="panel controls">
    <h2>Controls</h2>
    <div class="actions">
      <button class="hold" disabled={!can} aria-pressed={held}
        onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); hold(true); }}
        onPointerUp={() => hold(false)} onPointerCancel={() => hold(false)} onBlur={() => hold(false)}
        onKeyDown={event => key(event, true)} onKeyUp={event => key(event, false)}
        onContextMenu={event => event.preventDefault()}>Hold to trigger</button>
      <button disabled={!can} aria-pressed={now.aim} onClick={() => void flip('aim')}>Aim</button>
      <button disabled={!can} aria-pressed={now.reading} onClick={() => void flip('reading')}>Reading {now.reading ? 'on' : 'off'}</button>
      <TraceButton />
    </div>
    <Beeps scanner={scanner} />
  </section>;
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
  return <section class="panel">
    <h2>{isCradle(model) ? 'Cradle' : 'Device'}</h2>
    <dl class="facts">
      {facts.map(([name, fact]) => fact && <div key={name}><dt>{name}</dt><dd>{fact}</dd></div>)}
      {secrets.map(([name, secret]) => secret && <div key={name}>
        <dt>{name}</dt>
        <dd>{revealed.includes(name) ? secret : <button aria-label={`Show ${name}`} onClick={() => reveal([...revealed, name])}>Show</button>}</dd>
      </div>)}
    </dl>
  </section>;
}

export function Scanner() {
  const { scanner, scans } = useLab();
  if (!scanner) {
    return <div class="view scanner-view">
      <Guide />
      {scans.length > 0 && <Scans scans={scans} />}
    </div>;
  }
  const newest = scans[0];
  return <div class="view scanner-view">
    <div class="connected">
      <section class="panel latest" aria-live="polite">
        {newest ? <Entry key={newest.at} scan={newest} count={group(scans)[0]!.count} /> : <p class="waiting">Scan a code</p>}
      </section>
      <Scans scans={scans} />
      <div class="side">
        <Controls key={scanner.name} scanner={scanner} />
        <Identity scanner={scanner} />
        {!scanner.can.manage && <Trouble />}
      </div>
    </div>
  </div>;
}
