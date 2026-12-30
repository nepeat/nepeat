import { useEffect, useRef, useState } from 'preact/hooks';
import { takeCode } from '../pairing.js';
import { printerCode, printerVersion, SMALL_LENGTH, type PrintDaemon, type PrinterTarget } from '../../shared/printers.js';
import type { PrintOverview } from '../../shared/printing.js';
import { api } from '../api.js';
import { ask, Dialog, useContent } from '../dialog.js';
import { ago } from '../format.js';
import { useAction } from '../hooks.js';
import { useOnce } from '../server.js';
import { Field, Notice, Problem, Section } from '../ui.js';
import { LabelPicture, sendSticker, stickerOf } from './label.js';
import { PrinterPicker, usePrinter } from './picker.js';
import { PrinterHint, PrinterIcon, printerState } from './status.js';

const row = 'printer-row flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line py-3 wrap-anywhere [.section-head+&]:mt-3';
const form = 'flex flex-col gap-4';

interface Page {
  overview: PrintOverview;
  reload: () => void;
}

interface Setup {
  overview: PrintOverview;
  address?: string;
  printer?: PrinterTarget;
  onAdded: (printer: PrinterTarget) => void;
  /** Closes the dialog that it fills. */
  cancel?: () => void;
}

export function AddPrinter(props: Setup) {
  const { overview, address } = props;
  const network = overview.printers.filter((p) => p.connection === 'network' && p.serialNumber && p.address !== address);
  const [update, setUpdate] = useState<number>();
  if (!address || !network.length) return <PrinterForm {...props} />;
  const existing = network.find((p) => p.id === update);
  return (
    <>
      <Field label="Is this a new printer?">
        <select value={update ?? 0} onChange={(e) => setUpdate(+e.currentTarget.value)}>
          <option value="0">Add a new Zebra</option>
          {network.map((p) => <option key={p.id} value={p.id}>Update IP for {p.name}</option>)}
        </select>
      </Field>
      <PrinterForm {...props} printer={existing} key={update} />
    </>
  );
}

function PrinterForm({ overview, address, printer, onAdded, cancel }: Setup) {
  const daemons = overview.daemons.filter((d) => !d.revoked);
  const [version] = useState(() => printer && printerVersion(printer));
  const [daemon, setDaemon] = useState(printer?.daemonId ?? daemons[0]?.id);
  const [kind, setKind] = useState(printer?.kind ?? 'zebra');
  const [usb, setUsb] = useState(printer?.connection === 'usb');
  const [name, setName] = useState(printer?.name ?? '');
  const [ip, setIP] = useState(address ?? printer?.address ?? '');
  const [serial, setSerial] = useState(printer?.serialNumber ?? '');
  const [dpi, setDpi] = useState(printer?.dpi ?? 203);
  const { busy, error, run } = useAction();
  const zebra = kind === 'zebra';
  const network = zebra && !usb;
  useContent({ isUnsaved: false, isSending: busy });
  const leave = cancel && <button type="button" disabled={busy} onClick={cancel}>Cancel</button>;
  if (!daemons.length) return <><p>Pair a print daemon on the <a href="/printer">Label printer</a> page first.</p>{leave}</>;
  const save = <button class="primary" disabled={busy}>{printer ? 'Save printer' : 'Add printer'}</button>;
  return (
    <form class={`${form} ${leave ? '' : 'mb-2'}`} onSubmit={(event) => {
      event.preventDefault();
      void run(async () => onAdded(await api.savePrinter({
        name, kind, id: printer?.id, ...(version && { version }), connection: network ? 'network' : 'usb', daemonId: daemon!,
        address: network ? ip : null, dpi: zebra ? dpi : 203, serialNumber: zebra ? serial.trim() || null : null,
      })));
    }}>
      <Field label="Printer name">
        <input required value={name} maxLength={60} placeholder="Workshop cart" onInput={(e) => setName(e.currentTarget.value)} />
      </Field>
      <Field label="Print daemon">
        <select required value={String(daemon)} onChange={(e) => setDaemon(+e.currentTarget.value)}>
          {!daemons.some((d) => d.id === daemon) && <option value="">Choose a daemon</option>}
          {daemons.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </Field>
      <Field label="Printer and labels">
        <select disabled={!!printer || !!address} value={kind} onChange={(e) => setKind(e.currentTarget.value as PrinterTarget['kind'])}>
          <option value="zebra">Zebra · 2 × 1 in</option>
          <option value="signmaker">SignMaker · 2 in tape · USB · 203 dpi</option>
        </select>
      </Field>
      {zebra && <>
        <div class="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3">
          <Field label="Connection">
            <select value={network ? 'network' : 'usb'} disabled={!!address} onChange={(e) => setUsb(e.currentTarget.value === 'usb')}>
              <option value="network">Network · 9100</option>
              <option value="usb">USB</option>
            </select>
          </Field>
          <Field label="Resolution">
            <select value={String(dpi)} onChange={(e) => setDpi(e.currentTarget.value === '300' ? 300 : 203)}>
              <option value="203">203 dpi</option>
              <option value="300">300 dpi</option>
            </select>
          </Field>
        </div>
        {network && <Field label="IP address">
          <input required inputMode="decimal" value={ip} placeholder="192.0.2.42" onInput={(e) => setIP(e.currentTarget.value)} />
        </Field>}
        <Field label="Zebra serial number" hint={printer?.serialNumber ? 'Checked before every job, even after an address change.' : 'Leave blank to use the first Zebra that answers. Check its address first.'}>
          <input readOnly={!!printer?.serialNumber} value={serial} maxLength={64} onInput={(e) => setSerial(e.currentTarget.value)} />
        </Field>
      </>}
      <Problem text={error} />
      {leave ? <div class="buttons sticky mt-0">{leave}{save}</div> : save}
    </form>
  );
}

function Access({ current, initial, done, cancel, reload }: {
  current?: PrintDaemon;
  initial?: string;
  done: () => void;
  cancel: () => void;
  reload: () => void;
}) {
  const [name, setName] = useState(current?.name ?? '');
  const [code, setCode] = useState(initial ?? '');
  const [key, setKey] = useState<string>();
  const [paired, setPaired] = useState(true);
  const [info, setInfo] = useState<Awaited<ReturnType<typeof api.checkPairing>>>();
  const { busy, error, run } = useAction();
  useContent({ isUnsaved: false, isSending: busy });
  const check = () => run(async () => setInfo(await api.checkPairing(code)));
  useEffect(() => {
    if (initial) void check();
  }, []);
  if (key) return (
    <div class={`${form} mb-2`}>
      <Notice tone="warn">This key appears only once. Save it in the daemon’s key file, not in the Nix configuration.</Notice>
      <Field label="API key"><input readOnly value={key} onFocus={(e) => e.currentTarget.select()} /></Field>
      <button class="primary" type="button" onClick={done}>Done</button>
    </div>
  );
  return (
    <form class={form} autoComplete="off" onSubmit={(event) => {
      event.preventDefault();
      if (paired && !info) return void check();
      void run(async () => {
        if (paired && info) {
          await api.pairDaemon(code, info.fingerprint, name, current?.id);
          done();
        } else setKey((await api.makeDaemon(name, current?.id)).key);
        reload();
      });
    }}>
      <Field label="Sign in with">
        <select value={paired ? 'paired' : 'key'} disabled={busy} onChange={(e) => setPaired(e.currentTarget.value === 'paired')}>
          <option value="paired">Pairing code</option>
          <option value="key">API key</option>
        </select>
      </Field>
      {paired && (
        <Field label="Pairing code" hint="Continue only if this code is on your own label or in your station’s log. Restart the machine for a new code.">
          <input required maxLength={32} value={code} autoCapitalize="characters" spellcheck={false} disabled={busy}
            onInput={(e) => { setCode(e.currentTarget.value); setInfo(undefined); }} />
        </Field>
      )}
      {paired && info && (
        <div>
          <p>Check the first eight characters against the label.</p>
          <code class="wrap-anywhere text-quiet"><b class="text-xl text-ink">{info.fingerprint.slice(0, 8)}</b>{info.fingerprint.slice(8)}</code>
          <small class="mt-1 block">Expires at {new Date(info.expiresAt).toLocaleTimeString()}</small>
        </div>
      )}
      {(!paired || info) && <Field label="Daemon name">
        <input required value={name} readOnly={!!current} placeholder="Workshop" maxLength={80} onInput={(e) => setName(e.currentTarget.value)} />
      </Field>}
      {current && <Notice tone="warn">Replacing access for {current.name} disconnects its old login. Its printers stay in place.</Notice>}
      <Problem text={error} />
      <div class="buttons sticky mt-0">
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        <button class="primary" disabled={busy}>
          {paired && !info ? 'Check code' : paired ? 'Confirm and pair' : current ? 'Replace with API key' : 'Create API key'}
        </button>
      </div>
    </form>
  );
}

function Daemons({ overview, reload, initial }: Page & { initial?: string }) {
  const [editing, setEditing] = useState<PrintDaemon | 'new' | undefined>(initial ? 'new' : undefined);
  const { busy, error, run } = useAction();
  const [code, setCode] = useState(initial);
  const revoke = (daemon: PrintDaemon) => run(async () => {
    if (!await ask({ question: `Revoke access for ${daemon.name}?`, note: 'Its printers will stop taking new jobs.', yes: 'Revoke access' })) return;
    await api.revokeDaemon(daemon.id);
    reload();
  });
  return (
    <Section title="Print daemons" action={<button type="button" onClick={() => setEditing('new')}>Add daemon</button>}>
      {!overview.daemons.length && <p>Pair a home computer to print over USB or the local network without leaving a browser open.</p>}
      <Problem text={error} />
      {overview.daemons.map((d) => (
        <div class={row} key={d.id}>
          <div>
            <b>{d.name}</b>
            <small class="mt-1 block">{d.method === 'key' ? 'API key' : 'Paired'} · {d.revoked ? 'Revoked' : d.online ? 'Online' : 'Offline'}</small>
            <small class="mt-0.5 block" title={d.lastSeenAt ? new Date(d.lastSeenAt).toLocaleString() : undefined}>
              {d.lastSeenAt ? `Last contact ${ago(d.lastSeenAt)}` : 'Not connected yet'}
            </small>
          </div>
          <div class="buttons mt-0">
            <button type="button" class="link" onClick={() => setEditing(d)}>Replace access</button>
            {!d.revoked && <button type="button" class="link" disabled={busy} onClick={() => revoke(d)}>Revoke</button>}
          </div>
        </div>
      ))}
      {editing && <Dialog title={editing === 'new' ? 'Add print daemon' : 'Replace access'} onClose={() => {
        setEditing(undefined); setCode(undefined);
      }}>
        {(close, finish) => <Access initial={code} current={editing === 'new' ? undefined : editing} done={finish} cancel={close} reload={reload} />}
      </Dialog>}
    </Section>
  );
}

function Sticker({ source, overview, reload, done, cancel }: Page & { source: PrinterTarget; done: () => void; cancel: () => void }) {
  const picker = usePrinter(overview, { reload });
  const { printer } = picker;
  const { data, error: loadError } = useOnce(['session'], api.session);
  const { busy, run, error } = useAction();
  const request = useRef(crypto.randomUUID());
  useContent({ isUnsaved: false, isSending: busy });
  return (
    <div class={form}>
      <p>Scan this label to choose <b>{source.name}</b>{source.address ? ' while it has this address.' : '.'}</p>
      <PrinterPicker {...picker} />
      {data && printer && <LabelPicture class="self-start" label={stickerOf(source)} printer={printer} length={SMALL_LENGTH} publicUrl={data.publicUrl} />}
      <Problem text={loadError ?? error} />
      <div class="buttons sticky mt-0">
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        <button type="button" class="primary" disabled={!printer || !data || busy} onClick={() => run(async () => {
          await sendSticker(source, printer!, data!.publicUrl, request.current);
          reload();
          done();
        })}>Send sticker</button>
      </div>
    </div>
  );
}

export function Printers({ overview, reload }: Page) {
  const [editing, setEditing] = useState<PrinterTarget | 'new'>();
  const [stickerId, setSticker] = useState<number>();
  const [code] = useState(takeCode);
  const { printers, isAdmin, daemons } = overview;
  const sticker = printers.find((p) => p.id === stickerId);
  return (
    <>
      <Section title="Printers" action={isAdmin && daemons.some((d) => !d.revoked) &&
        <>
          <a href="/printer/zebra">Mobile Zebras</a>
          <button type="button" onClick={() => setEditing('new')}>Add printer</button>
        </>}>
        {printers.map((p) => (
          <div class={row} key={p.id}>
            <div>
              <b role="status" aria-atomic="true"><PrinterIcon class="mr-2" state={printerState(p)} />{p.name}</b>
              <small class="mt-0.5 block">
                {p.media === 'tape' ? '2 in tape' : '2 × 1 in'} · {p.dpi} dpi · {p.address ? `${p.address}:${p.port}` : printerCode(p)}
                {p.connection === 'usb' && ' · USB'}
                {p.daemonId && isAdmin && ` · ${daemons.find((d) => d.id === p.daemonId)?.name ?? ''}`}
              </small>
              <PrinterHint printer={p} overview={overview} />
            </div>
            <div class="buttons mt-0">
              {isAdmin && p.connection !== 'browser' && <button type="button" class="link" onClick={() => setEditing(p)}>Edit</button>}
              <button type="button" class="link" onClick={() => setSticker(p.id)}>Print sticker</button>
            </div>
          </div>
        ))}
      </Section>
      {isAdmin ? <Daemons overview={overview} reload={reload} initial={code ?? undefined} /> :
        code && <Notice tone="warn">Only an owner can pair a print daemon.</Notice>}
      {editing && <Dialog title={editing === 'new' ? 'Add printer' : 'Edit printer'} onClose={() => setEditing(undefined)}>
        {(close, finish) => (
          <AddPrinter printer={editing === 'new' ? undefined : editing} overview={overview} onAdded={() => { reload(); finish(); }} cancel={close} />
        )}
      </Dialog>}
      {sticker && <Dialog title="Print a printer sticker" onClose={() => setSticker(undefined)}>
        {(close, finish) => <Sticker source={sticker} overview={overview} reload={reload} done={finish} cancel={close} />}
      </Dialog>}
    </>
  );
}
