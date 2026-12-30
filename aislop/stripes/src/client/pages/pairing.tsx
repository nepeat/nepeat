import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Actions, Badge, Check, Dialog, Facts, Field, Notice, Panel, panel } from '@aislop/frontend/parts';
import { addressFromAttribute, extendedText, formatAddress, pairingText, parseAddress } from '../../pairing/address.js';
import {
  ADDRESS, commandCode, connects, CRADLE_CLASSIC, CRADLE_LE, HOST_TYPE, MODES, ON_CONTACTS, PAIRING_MODE, SECURITY, valueCode,
} from '../../pairing/codes.js';
import { exportList, KINDS, load, merge, readList, save, sorted, type Kind, type Order, type Pairing as Entry } from '../../pairing/list.js';
import { Barcode } from '../barcode.js';
import { fail, remember, useLab } from '../lab.js';
import { columns } from '../parts.js';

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

const Breaks = ({ children }: { children: string }) => <Notice tone="warn"><b class="text-warn">Breaks the link.</b> {children}</Notice>;

function Plate({ code, onLarge }: { code: Code; onLarge: (code: Code) => void }) {
  return <figure class="m-0 grid min-w-0 justify-items-center gap-2">
    <figcaption class="flex items-center gap-2 justify-self-stretch">
      <b class="min-w-0 flex-1 wrap-anywhere">{code.title}</b>
      {code.now && <Badge>Now</Badge>}
      <button onClick={() => onLarge(code)}>Large</button>
    </figcaption>
    <Barcode text={code.text} setting label={code.title} />
    {code.detail && <span class="font-mono text-sm">{code.detail}</span>}
  </figure>;
}

function Stage({ code, onLarge }: { code: Code; onLarge: (code: Code) => void }) {
  return <div class="grid min-w-0 grid-cols-1 gap-3 [&+&]:border-t [&+&]:border-line [&+&]:pt-3">
    {code.breaks && <Breaks>{code.breaks}</Breaks>}
    <Plate code={code} onLarge={onLarge} />
    {(code.back || code.hint) && <div class="grid grid-cols-1 gap-6 rounded-md border-[1.5px] border-dashed border-line p-3">
      <h3>Way back</h3>
      {code.back?.map(one => <Plate key={one.title} code={one} onLarge={onLarge} />)}
      {code.hint && <p>{code.hint}</p>}
    </div>}
  </div>;
}

function Large({ code, close }: { code: Code; close: () => void }) {
  const [shown, show] = useState(code);
  return <Dialog label={shown.title} width="w-[min(48rem,100vw-1rem)]" class="justify-items-center text-center" close={close}>
    <h2>{shown.title}</h2>
    {shown.breaks && <Breaks>{shown.breaks}</Breaks>}
    <Barcode class="w-full" text={shown.text} setting label={shown.title} height={60} />
    {shown.detail && <p class="font-mono text-sm">{shown.detail}</p>}
    {code.hint && <p>{code.hint}</p>}
    <Actions>
      {code.back && [code, ...code.back].filter(one => one !== shown).map(one =>
        <button key={one.title} onClick={() => show(one)}>{one === code ? one.title : `Way back: ${one.title}`}</button>)}
      <button class="main" onClick={close}>Close</button>
    </Actions>
  </Dialog>;
}

function Choices<T extends string | number>({ label, options, value, onChoose, onGround }: {
  onGround?: boolean; label: string; options: [T, ComponentChildren][]; value: T; onChoose: (value: T) => void;
}) {
  return <div class="flex flex-wrap gap-2" role="group" aria-label={label}>
    {options.map(([key, name]) => <button key={key} class={onGround ? 'flex-auto not-aria-pressed:bg-surface' : 'flex-auto'} aria-pressed={key === value} onClick={() => onChoose(key)}>{name}</button>)}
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

  return <div class={columns}>
    <Panel>
      <h3>Codes</h3>
      <Choices label="Code" value={chosen} onChoose={choose} options={Object.entries(codes).map(([key, [name]]) => [key, name])} />
      {chosen === 'pair' && <>
        {cradles.length > 1 && <select aria-label="Cradle" value={cradle?.id} onChange={event => pick(event.currentTarget.value)}>
          {cradles.map(entry => <option key={entry.id} value={entry.id}>{entry.name || formatAddress(entry.address)}</option>)}
        </select>}
        {!cradle && <><p>{CRADLE_HINT}</p><Actions><button onClick={() => add('cradle')}>Add cradle address</button></Actions></>}
      </>}
      {chosen === 'hold' && <select aria-label="Hold time" value={minutes} onChange={event => wait(event.currentTarget.value)}>
        {['15 minutes', '30 minutes', '60 minutes', '2 hours', '4 hours', '8 hours', '24 hours', 'forever'].map(time =>
          <option key={time} value={time.replace(' ', '-')}>{time}</option>)}
      </select>}
      {shown.map(code => <Stage key={code.title} code={code} onLarge={onLarge} />)}
    </Panel>
    <Panel>
      <h3>Lights and beeps</h3>
      <Facts facts={[
        ['Code read', 'High, low, high, low · green'],
        ['Connected', 'Low, high · cradle green off, then on'],
        ['Link lost', 'High, low · red'],
        ['Not reached', 'Long low, long high · red'],
        ['Refused', 'Long low, long high, twice (a locked cradle)'],
        ['Cradle amber', 'Charging; fast blink: fault'],
        ['Cradle red blink', 'Transmission error'],
      ]} />
      <h3>Only charges</h3>
      <Facts facts={[
        ['Power', 'On a wall adapter the CR2278-PC passes no data'],
        ['Check', 'Plugged into a computer, it appears under Connect'],
      ]} />
    </Panel>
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
  return <details class={`${panel} [&>*+*+*]:mt-3 open:[&>summary]:mb-3`}>
    <summary class="min-h-touch cursor-pointer content-center"><h3 class="inline">Passkey and security</h3></summary>
    <Facts facts={[
        ['Low (default)', 'No PIN'],
        ['Medium', 'Passkey'],
        ['High', 'Passkey; low energy modes only'],
      ]} />
    <Choices label="Security level" value={chosen} onChoose={choose} options={levels.map((code, index) => [index, code.title.replace(' security', '')])} />
    {levels[chosen] && <Stage code={levels[chosen]} onLarge={onLarge} />}
    <Field label="Passkey">
      <input inputMode="numeric" autoComplete="off" maxLength={6} value={digits} onInput={event => type(event.currentTarget.value.replace(/\D/g, ''))} />
    </Field>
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
    <div class={columns}>
      <Panel>
        <h3>Mode</h3>
        <select aria-label="Mode" value={host} onChange={event => choose(Number(event.currentTarget.value))}>
          {MODES.map(one => <option key={one.host} value={one.host}>{one.name}</option>)}
        </select>
        <Facts facts={[
        ['For', mode.use],
        ['Connects', connects(mode)],
        ['Settings', mode.manage ? 'Yes, over SSI' : 'No'],
        ...(mode.found ? [['Listed as', 'DS2278 and its serial number'] as [string, string]] : []),
      ]} />
      </Panel>
      <Panel>
        <h3>Scan</h3>
        {mode.calls && <Choices label="Step" value={shown} onChoose={go} options={[['mode', '1 · Mode'], ['pair', '2 · Pairing code']]} />}
        {shown === 'mode' && <Stage code={{ title: mode.name, text: valueCode(HOST_TYPE, mode.host), now: attributes.get(HOST_TYPE)?.value === mode.host, ...breaks }} onLarge={onLarge} />}
        {shown === 'pair' && !target && <Actions><button onClick={() => add('computer')}>Add computer address</button></Actions>}
        {shown === 'pair' && target && <>
          <select aria-label="Computer or phone" value={target.id} onChange={event => pick(event.currentTarget.value)}>
            {targets.map(entry => <option key={entry.id} value={entry.id}>{entry.name || formatAddress(entry.address)}</option>)}
          </select>
          <Check checked={extended} onChange={extend}>Mode in the same code (untested)</Check>
          <Stage code={{ ...entryCode(target), ...(extended && { text: extendedText(target.address, mode.host) }), ...breaks }} onLarge={onLarge} />
        </>}
      </Panel>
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
  return <Dialog label={draft.id ? 'Edit' : 'Add'} close={close}>
    <form class="grid gap-3" onSubmit={event => {
      event.preventDefault();
      if (!address) return;
      onSave({ ...draft, id: draft.id || crypto.randomUUID(), name: draft.name.trim(), address });
    }}>
      <h2>{draft.id ? 'Edit' : 'Add'}</h2>
      <Field label="Name"><input value={draft.name} onInput={event => set({ name: event.currentTarget.value })} /></Field>
      <Field label="Bluetooth address">
        <input class="font-mono text-sm" autoComplete="off" spellcheck={false} placeholder="00:11:22:33:44:55" value={draft.address} onInput={event => set({ address: event.currentTarget.value })} />
      </Field>
      {why && draft.address && <p class="text-bad" role="alert">{why}</p>}
      {scanner && <Actions>
        <button type="button" aria-pressed={since !== undefined} onClick={() => listen(since === undefined ? Date.now() : undefined)}>{since === undefined ? 'Scan it' : 'Waiting for a scan'}</button>
      </Actions>}
      {address && <Barcode class="justify-self-center" text={pairingText(address)} setting label={`Pairing code ${formatAddress(address)}`} />}
      <Field label="Kind">
        <select value={draft.kind} onChange={event => set({ kind: event.currentTarget.value as Kind })}>
          {KINDS.map(kind => <option key={kind} value={kind}>{kind[0]!.toUpperCase() + kind.slice(1)}</option>)}
        </select>
      </Field>
      <Field label="Note"><textarea rows={2} value={draft.note} onInput={event => set({ note: event.currentTarget.value })} /></Field>
      <Actions>
        <button class="main" disabled={!address}>Save</button>
        <button type="button" onClick={close}>Cancel</button>
      </Actions>
    </form>
  </Dialog>;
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
  return <Panel>
    <h3>Saved codes</h3>
    <Actions>
      <button class="main" onClick={() => add('computer')}>Add</button>
      {scanner && own && <button onClick={() => edit({ ...blank('cradle'), name: isCradle ? model : 'Cradle', address: formatAddress(own) })}>
        {isCradle || !model ? 'This cradle' : `Address from ${model}`}
      </button>}
      <button disabled={!list.length} onClick={() => download(list)}>Export</button>
      <label class="button focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-ink">Import
        <input class="sr-only min-h-0" type="file" accept="application/json,.json" onChange={async event => {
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
    </Actions>
    {removed && <div class="flex min-w-0 items-center justify-between gap-3" role="status">
      <span class="min-w-0 wrap-anywhere">Deleted {removed.name || formatAddress(removed.address)}</span>
      <button onClick={() => { keep(merge(list, [removed])); remove(undefined); }}>Undo</button>
    </div>}
    {list.length > 1 && <Field label="Sort">
      <select value={order} onChange={event => sort(event.currentTarget.value as Order)}>
        <option value="name">Name</option>
        <option value="used">Last used</option>
        <option value="kind">Kind</option>
      </select>
    </Field>}
    <ul class="divide-y divide-line border-t border-line empty:hidden">
      {sorted(list, order).map(entry => <li key={entry.id} class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 last:pb-0">
        <div class="grid min-w-0 wrap-anywhere">
          <b>{entry.name || 'Unnamed'}</b>
          <span class="font-mono text-sm">{formatAddress(entry.address)}</span>
          <small>{entry.kind}{entry.used ? ` · used ${new Date(entry.used).toLocaleDateString()}` : ''}</small>
          {entry.note && <small>{entry.note}</small>}
        </div>
        <Actions>
          <button onClick={() => onLarge(fromList(entry, list.find(one => one.kind === 'cradle')))}>Show</button>
          <button onClick={() => edit({ ...entry, address: formatAddress(entry.address) })}>Edit</button>
          <button onClick={() => { keep(list.filter(one => one.id !== entry.id)); remove(entry); }}>Delete</button>
        </Actions>
      </li>)}
    </ul>
  </Panel>;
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

  return <div class="pairing-view grid grid-cols-1 gap-4">
    <Choices onGround label="Connect" value={way} onChoose={go} options={[['cradle', 'To a cradle'], ['computer', 'To a computer or phone']]} />
    {way === 'cradle' ? <Cradle {...shared} /> : <Computer {...shared} />}
    <Saved {...shared} keep={keep} edit={edit} />
    <div class="pairing-labels">
      {sorted(list, 'name').map(entry => <div key={entry.id}>
        <b>{entry.name || entry.kind}</b>
        <Barcode text={pairingText(entry.address)} setting height={30} />
        <span class="font-mono text-sm">{formatAddress(entry.address)}</span>
      </div>)}
    </div>
    {large && <Large code={large} close={() => enlarge(undefined)} />}
    {draft && <Editor start={draft} close={() => edit(undefined)} onSave={entry => { keep(merge(list, [entry])); edit(undefined); }} />}
  </div>;
}
