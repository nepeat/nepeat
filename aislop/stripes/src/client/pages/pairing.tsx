import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { useDismiss } from '@aislop/frontend/dialog';
import { addressFromAttribute, extendedText, formatAddress, pairingText, parseAddress } from '../../pairing/address.js';
import {
  ADDRESS, commandCode, connects, CRADLE_CLASSIC, CRADLE_LE, HOST_TYPE, MODES, ON_CONTACTS, PAIRING_MODE, SECURITY, valueCode,
} from '../../pairing/codes.js';
import { exportList, KINDS, load, merge, readList, save, sorted, type Kind, type Order, type Pairing as Entry } from '../../pairing/list.js';
import { Barcode } from '../barcode.js';
import { fail, remember, useLab } from '../lab.js';
import './pairing.css';

interface Code {
  title: string;
  text: string;
  /** What stops working. */
  breaks?: string;
  /** Codes that undo it. */
  back?: Code[];
  /** Shown where a way back has no barcode. */
  hint?: string;
  detail?: string;
  now?: boolean;
  /** The saved entry this code belongs to. */
  entry?: string;
}

const CRADLE_HINT = 'Set it in the cradle, or scan the code on the cradle.';

const cradleMode = (): Code => ({ title: 'Cradle mode', text: valueCode(HOST_TYPE, CRADLE_CLASSIC) });
const entryCode = (entry: Entry): Code =>
  ({ title: entry.name || formatAddress(entry.address), text: pairingText(entry.address), detail: formatAddress(entry.address), entry: entry.id });

function wayBack(cradle: Entry | undefined): Pick<Code, 'back' | 'hint'> {
  return cradle
    ? { back: [cradleMode(), { ...entryCode(cradle), title: cradle.name || 'Cradle code' }] }
    : { back: [cradleMode()], hint: 'Then set it in the cradle, or scan the code on the cradle.' };
}

/** What a saved code does to the present link, for the large view. */
const fromList = (entry: Entry, cradle: Entry | undefined): Code => entry.kind === 'cradle'
  ? entryCode(entry)
  : { ...entryCode(entry), breaks: 'Ends the link to the cradle.', ...wayBack(cradle) };

function Plate({ code, onLarge }: { code: Code; onLarge: (code: Code) => void }) {
  return <figure class="pairing-plate">
    <figcaption>
      <b>{code.title}</b>
      {code.now && <span class="badge">Now</span>}
      <button onClick={() => onLarge(code)}>Large</button>
    </figcaption>
    <Barcode text={code.text} setting label={code.title} />
    {code.detail && <span class="mono">{code.detail}</span>}
  </figure>;
}

function Stage({ code, onLarge }: { code: Code; onLarge: (code: Code) => void }) {
  return <div class="pairing-stage">
    {code.breaks && <p class="pairing-warning"><b>Breaks the link.</b> {code.breaks}</p>}
    <Plate code={code} onLarge={onLarge} />
    {(code.back || code.hint) && <div class="pairing-back">
      <h3>Way back</h3>
      {code.back?.map(one => <Plate key={one.title} code={one} onLarge={onLarge} />)}
      {code.hint && <p>{code.hint}</p>}
    </div>}
  </div>;
}

function Large({ code, close }: { code: Code; close: () => void }) {
  const [shown, show] = useState(code);
  const dismiss = useDismiss(close);
  return <dialog class="pairing-large" ref={dialog => { if (dialog && !dialog.open) dialog.showModal(); }} {...dismiss}>
    <h2>{shown.title}</h2>
    {shown.breaks && <p class="pairing-warning"><b>Breaks the link.</b> {shown.breaks}</p>}
    <Barcode text={shown.text} setting label={shown.title} height={60} />
    {shown.detail && <p class="mono">{shown.detail}</p>}
    {code.hint && <p>{code.hint}</p>}
    <div class="actions">
      {code.back && [code, ...code.back].filter(one => one !== shown).map(one =>
        <button key={one.title} onClick={() => show(one)}>{one === code ? one.title : `Way back: ${one.title}`}</button>)}
      <button class="main" onClick={close}>Close</button>
    </div>
  </dialog>;
}

function Choices<T extends string | number>({ label, options, value, onChoose }: {
  label: string; options: [T, ComponentChildren][]; value: T; onChoose: (value: T) => void;
}) {
  return <div class="pairing-choices" role="group" aria-label={label}>
    {options.map(([key, name]) => <button key={key} aria-pressed={key === value} onClick={() => onChoose(key)}>{name}</button>)}
  </div>;
}

interface Shared {
  list: Entry[];
  cradle?: Entry;
  onLarge: (code: Code) => void;
  add: (kind: Kind) => void;
}

function Cradle({ list, cradle: recent, onLarge, add }: Shared) {
  const { attributes } = useLab();
  const [chosen, choose] = useState('pair');
  const [which, pick] = useState('');
  const [minutes, wait] = useState('15-minutes');
  const cradles = list.filter(entry => entry.kind === 'cradle');
  const cradle = cradles.find(entry => entry.id === which) ?? recent;
  const back = wayBack(cradle);
  const is = (id: number, value: number) => attributes.get(id)?.value === value;
  const setting = (id: number, value: number, title: string): Code => ({ title, text: valueCode(id, value), now: is(id, value) });
  const command = (key: string, title: string): Code => ({ title, text: commandCode(key) });
  const defaults = (key: string, title: string): Code => ({
    ...command(key, title),
    breaks: 'Ends pairing; this page may lose the scanner.',
    back: [...back.back!, { title: 'USB: SNAPI, for this page', text: commandCode('host-snapi-imaging') }],
    hint: back.hint,
  });

  const codes: Record<string, [string, Code[]]> = {
    pair: ['Pair', cradle ? [entryCode(cradle)] : []],
    mode: ['Mode', [
      { ...setting(HOST_TYPE, CRADLE_LE, 'Cradle, low energy'), breaks: 'The radio restarts and drops the present link.', ...back },
    ]],
    contacts: ['On contacts', [
      setting(ON_CONTACTS, 1, 'Pair on contacts: on'),
      { ...setting(ON_CONTACTS, 0, 'Pair on contacts: off'), breaks: 'Setting it in the cradle no longer pairs.', back: [setting(ON_CONTACTS, 1, 'Pair on contacts: on')] },
    ]],
    lock: ['Lock', [
      setting(PAIRING_MODE, 0, 'Unlocked pairing'),
      { ...setting(PAIRING_MODE, 1, 'Locked pairing'), breaks: 'The cradle refuses every other scanner.', back: [setting(PAIRING_MODE, 0, 'Unlocked pairing')] },
      { ...command('lock-override', 'Lock override'), detail: 'Then the cradle code', breaks: 'Takes the cradle from the scanner that holds it.', hint: 'Set that scanner in the cradle.' },
    ]],
    hold: ['Hold time', [command(`cradle-connection-maintenance-interval-set-interval-to-${minutes}`, 'Locked cradle holds the link')]],
    unpair: ['Unpair', [{ ...command('unpair', 'Unpair'), breaks: 'Scans stop arriving.', ...back }]],
    restore: ['Restore defaults', [defaults('restore-defaults', 'Restore defaults')]],
    factory: ['Factory defaults', [defaults('set-factory-defaults', 'Factory defaults')]],
  };
  const [, shown] = codes[chosen]!;

  return <div class="columns">
    <section class="panel">
      <h3>Codes</h3>
      <Choices label="Code" value={chosen} onChoose={choose} options={Object.entries(codes).map(([key, [name]]) => [key, name])} />
      {chosen === 'pair' && <>
        {cradles.length > 1 && <select aria-label="Cradle" value={cradle?.id} onChange={event => pick(event.currentTarget.value)}>
          {cradles.map(entry => <option key={entry.id} value={entry.id}>{entry.name || formatAddress(entry.address)}</option>)}
        </select>}
        {!cradle && <><p>{CRADLE_HINT}</p><div class="actions"><button onClick={() => add('cradle')}>Add cradle address</button></div></>}
      </>}
      {chosen === 'hold' && <select aria-label="Hold time" value={minutes} onChange={event => wait(event.currentTarget.value)}>
        {['15 minutes', '30 minutes', '60 minutes', '2 hours', '4 hours', '8 hours', '24 hours', 'forever'].map(time =>
          <option key={time} value={time.replace(' ', '-')}>{time}</option>)}
      </select>}
      {shown.map(code => <Stage key={code.title} code={code} onLarge={onLarge} />)}
    </section>
    <section class="panel">
      <h3>Lights and beeps</h3>
      <dl class="facts">
        <div><dt>Code read</dt><dd>High, low, high, low · green</dd></div>
        <div><dt>Connected</dt><dd>Low, high · cradle green off, then on</dd></div>
        <div><dt>Link lost</dt><dd>High, low · red</dd></div>
        <div><dt>Not reached</dt><dd>Long low, long high · red</dd></div>
        <div><dt>Refused</dt><dd>Long low, long high, twice (a locked cradle)</dd></div>
        <div><dt>Cradle amber</dt><dd>Charging; fast blink: fault</dd></div>
        <div><dt>Cradle red blink</dt><dd>Transmission error</dd></div>
      </dl>
      <h3>Only charges</h3>
      <dl class="facts">
        <div><dt>Power</dt><dd>On a wall adapter the CR2278-PC passes no data</dd></div>
        <div><dt>Check</dt><dd>Plugged into a computer, it appears under Connect</dd></div>
      </dl>
    </section>
  </div>;
}

function Passkey({ onLarge }: { onLarge: (code: Code) => void }) {
  const { attributes } = useLab();
  const [digits, type] = useState('');
  const level = (value: number, title: string): Code => ({
    title, text: valueCode(SECURITY, value), now: attributes.get(SECURITY)?.value === value,
    breaks: 'Pair again afterwards; remove the scanner from the computer first.',
    ...(value > 0 && { back: [{ title: 'Low security', text: valueCode(SECURITY, 0) }] }),
  });
  const levels = [level(0, 'Low security'), level(1, 'Medium security'), level(2, 'High security')];
  const [chosen, choose] = useState(-1);
  return <details class="panel">
    <summary><h3>Passkey and security</h3></summary>
    <dl class="facts">
      <div><dt>Low (default)</dt><dd>No PIN</dd></div>
      <div><dt>Medium</dt><dd>Passkey</dd></div>
      <div><dt>High</dt><dd>Passkey; low energy modes only</dd></div>
    </dl>
    <Choices label="Security level" value={chosen} onChoose={choose} options={levels.map((code, index) => [index, code.title.replace(' security', '')])} />
    {levels[chosen] && <Stage code={levels[chosen]} onLarge={onLarge} />}
    <label class="pairing-field">Passkey
      <input inputMode="numeric" autoComplete="off" maxLength={6} value={digits} onInput={event => type(event.currentTarget.value.replace(/\D/g, ''))} />
    </label>
    {[...digits].map((digit, index) => <Plate key={`${index}${digit}`} code={{ title: `Digit ${index + 1}: ${digit}`, text: commandCode(`digit-${digit}`) }} onLarge={onLarge} />)}
  </details>;
}

function Computer({ list, cradle, onLarge, add }: Shared) {
  const { attributes } = useLab();
  const [host, choose] = useState(MODES[0]!.host);
  const [step, go] = useState<'mode' | 'pair'>('mode');
  const [which, pick] = useState('');
  const [extended, extend] = useState(false);
  const mode = MODES.find(one => one.host === host)!;
  const targets = sorted(list.filter(entry => entry.kind !== 'cradle'), 'used');
  const target = targets.find(entry => entry.id === which) ?? targets[0];
  const shown = mode.calls ? step : 'mode';
  const breaks = { breaks: 'The cradle stops getting scans.', ...wayBack(cradle) };
  return <>
    <div class="columns">
      <section class="panel">
        <h3>Mode</h3>
        <select aria-label="Mode" value={host} onChange={event => choose(Number(event.currentTarget.value))}>
          {MODES.map(one => <option key={one.host} value={one.host}>{one.name}</option>)}
        </select>
        <dl class="facts">
          <div><dt>For</dt><dd>{mode.use}</dd></div>
          <div><dt>Connects</dt><dd>{connects(mode)}</dd></div>
          <div><dt>Settings</dt><dd>{mode.manage ? 'Yes, over SSI' : 'No'}</dd></div>
          {mode.found && <div><dt>Listed as</dt><dd>DS2278 and its serial number</dd></div>}
        </dl>
      </section>
      <section class="panel">
        <h3>Scan</h3>
        {mode.calls && <Choices label="Step" value={shown} onChoose={go} options={[['mode', '1 · Mode'], ['pair', '2 · Pairing code']]} />}
        {shown === 'mode' && <Stage code={{ title: mode.name, text: valueCode(HOST_TYPE, mode.host), now: attributes.get(HOST_TYPE)?.value === mode.host, ...breaks }} onLarge={onLarge} />}
        {shown === 'pair' && !target && <div class="actions"><button onClick={() => add('computer')}>Add computer address</button></div>}
        {shown === 'pair' && target && <>
          <select aria-label="Computer or phone" value={target.id} onChange={event => pick(event.currentTarget.value)}>
            {targets.map(entry => <option key={entry.id} value={entry.id}>{entry.name || formatAddress(entry.address)}</option>)}
          </select>
          <label class="pairing-check"><input type="checkbox" checked={extended} onChange={event => extend(event.currentTarget.checked)} />Mode in the same code (untested)</label>
          <Stage code={{ ...entryCode(target), ...(extended && { text: extendedText(target.address, mode.host) }), ...breaks }} onLarge={onLarge} />
        </>}
      </section>
    </div>
    <Passkey onLarge={onLarge} />
  </>;
}

interface Draft extends Omit<Entry, 'address'> {
  address: string;
}

const blank = (kind: Kind): Draft => ({ id: '', name: '', address: '', kind, note: '', used: 0 });

function Editor({ start, onSave, close }: { start: Draft; onSave: (entry: Entry) => void; close: () => void }) {
  const { scanner, scans } = useLab();
  const [draft, change] = useState(start);
  const [since, listen] = useState<number>();
  const dismiss = useDismiss(close);
  const heard = since === undefined ? undefined : scans.find(scan => scan.at >= since);
  useEffect(() => {
    if (!heard) return;
    listen(undefined);
    change(current => ({ ...current, address: heard.text }));
  }, [heard]);
  let address: string | undefined;
  let why: string | undefined;
  try {
    address = parseAddress(draft.address);
  } catch (error) {
    why = (error as Error).message;
  }
  const set = (part: Partial<Draft>) => change({ ...draft, ...part });
  return <dialog class="pairing-editor" ref={dialog => { if (dialog && !dialog.open) dialog.showModal(); }} {...dismiss}>
    <form onSubmit={event => {
      event.preventDefault();
      if (!address) return;
      onSave({ ...draft, id: draft.id || crypto.randomUUID(), name: draft.name.trim(), address });
    }}>
      <h2>{draft.id ? 'Edit' : 'Add'}</h2>
      <label class="pairing-field">Name<input value={draft.name} onInput={event => set({ name: event.currentTarget.value })} /></label>
      <label class="pairing-field">Bluetooth address
        <input class="mono" autoComplete="off" spellcheck={false} placeholder="00:11:22:33:44:55" value={draft.address} onInput={event => set({ address: event.currentTarget.value })} />
      </label>
      {why && draft.address && <p class="pairing-error" role="alert">{why}</p>}
      {scanner && <div class="actions">
        <button type="button" aria-pressed={since !== undefined} onClick={() => listen(since === undefined ? Date.now() : undefined)}>{since === undefined ? 'Scan it' : 'Waiting for a scan'}</button>
      </div>}
      {address && <Barcode text={pairingText(address)} setting label={`Pairing code ${formatAddress(address)}`} />}
      <label class="pairing-field">Kind
        <select value={draft.kind} onChange={event => set({ kind: event.currentTarget.value as Kind })}>
          {KINDS.map(kind => <option key={kind} value={kind}>{kind[0]!.toUpperCase() + kind.slice(1)}</option>)}
        </select>
      </label>
      <label class="pairing-field">Note<textarea rows={2} value={draft.note} onInput={event => set({ note: event.currentTarget.value })} /></label>
      <div class="actions">
        <button class="main" disabled={!address}>Save</button>
        <button type="button" onClick={close}>Cancel</button>
      </div>
    </form>
  </dialog>;
}

function download(list: readonly Entry[]) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([exportList(list)], { type: 'application/json' }));
  link.download = 'stripes-pairing-codes.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function Saved({ list, keep, onLarge, add, edit }: Shared & { keep: (list: Entry[]) => void; edit: (draft: Draft) => void }) {
  const { scanner, attributes } = useLab();
  const [order, sort] = useState<Order>('name');
  const [removed, remove] = useState<Entry>();
  const own = addressFromAttribute(attributes.get(ADDRESS)?.value);
  const model = String(attributes.get(533)?.value ?? '').trim();
  const isCradle = model.startsWith('CR');
  return <section class="panel">
    <h3>Saved codes</h3>
    <div class="actions">
      <button class="main" onClick={() => add('computer')}>Add</button>
      {scanner && own && <button onClick={() => edit({ ...blank('cradle'), name: isCradle ? model : 'Cradle', address: formatAddress(own) })}>
        {isCradle || !model ? 'This cradle' : `Address from ${model}`}
      </button>}
      <button disabled={!list.length} onClick={() => download(list)}>Export</button>
      <label class="button">Import
        <input class="pairing-file" type="file" accept="application/json,.json" onChange={async event => {
          const input = event.currentTarget;
          const file = input.files?.[0];
          if (!file) return;
          try {
            keep(merge(list, readList(await file.text())));
          } catch (error) {
            fail(error);
          }
          input.value = '';
        }} />
      </label>
      <button disabled={!list.length} onClick={() => print()}>Print labels</button>
    </div>
    {removed && <div class="pairing-undo" role="status">
      <span>Deleted {removed.name || formatAddress(removed.address)}</span>
      <button onClick={() => { keep(merge(list, [removed])); remove(undefined); }}>Undo</button>
    </div>}
    {list.length > 1 && <label class="pairing-field">Sort
      <select value={order} onChange={event => sort(event.currentTarget.value as Order)}>
        <option value="name">Name</option>
        <option value="used">Last used</option>
        <option value="kind">Kind</option>
      </select>
    </label>}
    <ul class="pairing-list">
      {sorted(list, order).map(entry => <li key={entry.id}>
        <div>
          <b>{entry.name || 'Unnamed'}</b>
          <span class="mono">{formatAddress(entry.address)}</span>
          <small>{entry.kind}{entry.used ? ` · used ${new Date(entry.used).toLocaleDateString()}` : ''}</small>
          {entry.note && <small>{entry.note}</small>}
        </div>
        <div class="actions">
          <button onClick={() => onLarge(fromList(entry, list.find(one => one.kind === 'cradle')))}>Show</button>
          <button onClick={() => edit({ ...entry, address: formatAddress(entry.address) })}>Edit</button>
          <button onClick={() => { keep(list.filter(one => one.id !== entry.id)); remove(entry); }}>Delete</button>
        </div>
      </li>)}
    </ul>
  </section>;
}

export function Pairing() {
  const { scanner } = useLab();
  const [list, show] = useState(load);
  const [way, go] = useState<'cradle' | 'computer'>('cradle');
  const [large, enlarge] = useState<Code>();
  const [draft, edit] = useState<Draft>();

  useEffect(() => {
    if (!scanner?.can.manage) return;
    scanner.getAttributes([HOST_TYPE, ADDRESS, PAIRING_MODE, ON_CONTACTS, SECURITY]).then(found => remember(found.values())).catch(fail);
  }, [scanner]);

  const keep = (next: Entry[]) => {
    show(next);
    try {
      save(next);
    } catch (error) {
      fail(error);
    }
  };
  const onLarge = (code: Code) => {
    enlarge(code);
    if (code.entry) keep(list.map(entry => entry.id === code.entry ? { ...entry, used: Date.now() } : entry));
  };
  const cradle = sorted(list.filter(entry => entry.kind === 'cradle'), 'used')[0];
  const shared: Shared = { list, cradle, onLarge, add: kind => edit(blank(kind)) };

  return <div class="view pairing-view">
    <Choices label="Connect" value={way} onChoose={go} options={[['cradle', 'To a cradle'], ['computer', 'To a computer or phone']]} />
    {way === 'cradle' ? <Cradle {...shared} /> : <Computer {...shared} />}
    <Saved {...shared} keep={keep} edit={edit} />
    <div class="pairing-labels">
      {sorted(list, 'name').map(entry => <div key={entry.id}>
        <b>{entry.name || entry.kind}</b>
        <Barcode text={pairingText(entry.address)} setting height={30} />
        <span class="mono">{formatAddress(entry.address)}</span>
      </div>)}
    </div>
    {large && <Large code={large} close={() => enlarge(undefined)} />}
    {draft && <Editor start={draft} close={() => edit(undefined)} onSave={entry => { keep(merge(list, [entry])); edit(undefined); }} />}
  </div>;
}
