import { useRef, useState } from 'preact/hooks';
import { encode } from 'uqr';
import { printerAddress } from '../../shared/printers.js';
import {
  differences, passwordLabel, ZQ_NAME, type ZebraHost, type ZebraPrinter, type ZebraRequest, type ZebraStatus,
} from '../../shared/zebra.js';
import { api } from '../api.js';
import { ask, Dialog, useContent } from '../dialog.js';
import { ago } from '../format.js';
import { messageOf, useAction } from '../hooks.js';
import { ScanPanel } from '../scanner.js';
import { client, queries, useServer } from '../server.js';
import { Field, Notice, PendingPage, Problem, Section, useTitle } from '../ui.js';

const card = 'min-w-0 rounded-md border border-line bg-surface wrap-anywhere';

async function seal(publicKey: string, request: ZebraRequest, value: string) {
  const key = await crypto.subtle.importKey('spki', Uint8Array.from(atob(publicKey), (c) => c.charCodeAt(0)),
    { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const encrypted = await crypto.subtle.encrypt({ name: 'RSA-OAEP', label: passwordLabel(request) }, key, new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(encrypted)));
}

function AddressCode({ address }: { address: string }) {
  const { data, size } = encode(address, { border: 4, ecc: 'L', maxVersion: 1 });
  return (
    <svg class="flex-none" width="87" height="87" role="img" aria-label={`Address code for ${address}`} viewBox={`0 0 ${size} ${size}`}>
      <rect width={size} height={size} fill="white" />
      <path fill="black" d={data.map((row, y) => row.map((bit, x) => bit ? `M${x},${y}h1v1h-1z` : '').join('')).join('')} />
    </svg>
  );
}

interface ReviewProps {
  printer: ZebraPrinter;
  host: ZebraHost;
  restore: boolean;
  previous: string;
  onDone: (status: ZebraStatus, profile: string) => void;
  close: () => void;
}

function Review({ printer, host, restore, previous, onDone, close }: ReviewProps) {
  const { busy, error, run } = useAction();
  const [name, setName] = useState(printer.name);
  const initial = printer.network !== 'ethernet' ? '' : printer.profile ?
    (host.profiles.includes(printer.profile) ? printer.profile : '') :
    (host.profiles.includes(previous) ? previous : host.profiles.length === 1 ? host.profiles[0]! : '');
  const [profile, setProfile] = useState(initial);
  const [replace, setReplace] = useState(false);
  const [typed, setTyped] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const { serial, address } = printer;
  useContent({ isSending: busy, isUnsaved: typed || name !== printer.name || profile !== initial || replace });
  const send = () => run(async () => {
    if (!host.online || !host.publicKey) throw new Error('The print host is offline.');
    if (!restore && !ZQ_NAME.test(name.trim())) throw new Error('Start with a letter or number. Use up to 17 letters, numbers, spaces, dots, dashes or underscores.');
    const request: ZebraRequest = restore ? { action: 'restore', serial, address } :
      { action: 'apply', serial, address, name: name.trim(), profile: profile || null, replace };
    const input = password.current;
    const value = input?.value;
    if (input) input.value = '';
    setTyped(false);
    if (restore && printer.restorePassword && !value) throw new Error('Enter the previous Wi-Fi password.');
    const sealed = value ? await seal(host.publicKey, request, value) : null;
    onDone(await api.setupZebra(host.id, request, sealed), restore ? '' : profile);
  });

  return (
    <>
      <p class="wrap-anywhere"><strong>{printer.model}</strong> · {serial} · {address}</p>
      {restore ? (
        <p>Restore the name, label settings, menu and any Wi-Fi settings changed by this host. Remove the three binventory display files. Ethernet stays as it is.</p>
      ) : (
        <>
          <div class="mt-3 mb-1 grid grid-cols-[repeat(auto-fit,minmax(min(8.5rem,100%),1fr))] gap-3 *:m-0 *:min-w-0">
            <Field label="Printer name">
              <input type="text" value={name} disabled={busy} maxLength={17} onInput={(event) => setName(event.currentTarget.value)} />
            </Field>
            {!!host.profiles.length && (
              <Field label="Wi-Fi profile">
                <select class="px-2" disabled={busy || printer.network !== 'ethernet'} value={profile} onChange={(event) => {
                  setProfile(event.currentTarget.value);
                  setReplace(false);
                  setTyped(false);
                  if (password.current) password.current.value = '';
                }}>
                  <option value="">No change</option>
                  {host.profiles.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
                </select>
              </Field>
            )}
          </div>
          <small>{!host.profiles.length ? `No profiles on ${host.name}. Wi-Fi stays as it is.` :
            printer.network !== 'ethernet' ? 'Dock on Ethernet to change Wi-Fi.' :
              profile ? `${host.name} sends Wi-Fi last over Ethernet.` : 'Wi-Fi stays as it is.'}</small>
          <div class={`${card} my-2 flex items-center gap-3 p-2`}>
            <AddressCode address={address} />
            <div>
              <b>IPBarcode</b> on the right key
              <small class="block">Shows the active IP. Left key goes back.</small>
              <small class="block">2 × 1 in · 203 dpi · gap labels</small>
            </div>
          </div>
          <small>{profile ? 'Backup excludes Wi-Fi passwords. Keep yours.' : 'Settings backed up before sending.'}</small>
          {!!profile && profile === printer.profile && (
            <label class="flex min-h-touch items-center gap-3"><input type="checkbox" class="m-0 size-6 min-h-0 flex-none accent-ink" disabled={busy} checked={replace} onChange={() => setReplace(!replace)} />Resend the host password</label>
          )}
        </>
      )}
      {(restore ? printer.restorePassword : !!profile) && (
        <Field label={restore ? 'Previous Wi-Fi password' : 'One-time Wi-Fi password'}
          hint={restore ? 'Needed to put back the original network.' : 'Blank uses the host file. Never saved here.'}>
          <input type="password" ref={password} maxLength={63} disabled={busy} autoComplete="new-password" onInput={(e) => setTyped(!!e.currentTarget.value)} />
        </Field>
      )}
      <Problem text={error} reveal />
      <div class="buttons sticky">
        <button type="button" onClick={close} disabled={busy}>Cancel</button>
        <button type="button" class="primary" onClick={send} disabled={busy || !host.online}>
          {busy ? 'Checking readback…' : restore ? 'Restore settings' : 'Send settings'}
        </button>
      </div>
    </>
  );
}

const level = (value: number | null) => value === null ? '—' : `${value}%`;

function PrinterInfo({ printer: p }: { printer: ZebraPrinter }) {
  const stale = Date.now() - p.seenAt > 90_000;
  const network = p.network === 'wifi' ? 'Wi-Fi' : p.network === 'ethernet' ? 'Ethernet' : 'Unknown network';
  const waiting = p.waitingSince !== null;
  const late = waiting && Date.now() - p.waitingSince! > 120_000;
  return (
    <>
      <div class="mb-2 flex items-center justify-between gap-3">
        <b class="font-condensed text-xl leading-tight">{p.name}</b>
        <span class={`badge ${stale || p.drift.length || waiting ? 'badge-warn' : ''}`}>
          {stale ? 'Last known' : waiting ? 'Waiting for Wi-Fi' : p.drift.length ? 'Differs' : p.managed ? 'Settings match' : 'Not set up'}
        </span>
      </div>
      <div class="grid gap-3 text-[0.95rem] tabular-nums min-[40rem]:grid-cols-[1fr_0.9fr_1.25fr]">
        <div>{p.model} · {p.serial}<small class="block">{p.firmware} · Link-OS {p.linkOs}</small></div>
        <div>{p.address}<small class="block">{network}{p.profile ? ` · ${p.profile}` : ''}</small></div>
        <div>Battery {level(p.battery)} · Signal {level(p.signal)}<small class="block"><span class={p.paper === 'out' ? 'text-bad' : ''}>Paper {p.paper}</span> · Seen {ago(p.seenAt)}</small></div>
      </div>
      {!!p.drift.length && <p class="text-warn">Check: {p.drift.map((key) => differences[key]).join(', ')}</p>}
      {waiting && (
        <Notice tone="warn">{late ? 'Wi-Fi not confirmed. Check the new IP or dock again to retry the profile or restore.' :
          'Undock and turn the printer off and on. Waiting for the same serial number on Wi-Fi…'}</Notice>
      )}
    </>
  );
}

export function ZebraPage() {
  useTitle('Mobile Zebras');
  const { data, error, reload: load } = useServer(queries.zebras);
  /** An answer that is still on its way is from before the printer was set up. */
  const reload = async () => {
    await client.cancelQueries({ queryKey: queries.zebras.queryKey });
    await load();
  };
  const { busy, error: problem, run } = useAction();
  const [hostId, setHostId] = useState<number>();
  const [review, setReview] = useState<{ serial: string; restore: boolean }>();
  const [notice, setNotice] = useState('');
  const [previous, remember] = useState('');
  if (!data) return <PendingPage error={error} />;
  const host = data.hosts.find((h) => h.id === hostId) ?? data.hosts.find((h) => h.online) ?? data.hosts[0];
  const selected = data.printers.find((p) => p.serial === review?.serial);
  const owner = data.hosts.find((h) => h.id === selected?.daemonId);
  const managed = data.printers.filter((p) => p.managed);
  const inspect = (text: string, daemonId = host?.id, preview = true) => run(async () => {
    setNotice('');
    const address = printerAddress(text);
    if (!address || !daemonId) throw new Error('Type or scan the printer’s IPv4 address.');
    const result = await api.setupZebra(daemonId, { action: 'inspect', address });
    await reload();
    if (preview) setReview({ serial: result.serial, restore: false });
  });
  const resend = (printers: ZebraPrinter[]) => run(async () => {
    if (!await ask({
      question: printers.length === 1 ? `Send settings to ${printers[0]!.name} again?` : `Send settings to ${printers.length} printers?`,
      note: 'Checks the saved name, screen, label settings and profile on each host. Wi-Fi changes need Ethernet.',
      yes: 'Send again',
    })) return;
    const failed: string[] = [];
    setNotice('');
    for (const { name, serial, address, daemonId } of printers) {
      try {
        await api.setupZebra(daemonId, { action: 'resend', serial, address });
      } catch (error) {
        failed.push(`${name}: ${messageOf(error)}`);
      }
    }
    await reload();
    if (failed.length) throw new Error(failed.join(' '));
    setNotice('Settings checked against the printers.');
  });
  return (
    <main class="[&_.entry_button]:flex-none">
      <a href="/printer">Printers</a>
      <h1>Mobile Zebras</h1>
      <p>Dock a ZQ610 on trusted Ethernet. Scan or enter its IP to review settings.</p>
      {data.hosts.length > 1 && (
        <Field label="Print host">
          <select value={host?.id} disabled={busy} onChange={(e) => { setHostId(Number(e.currentTarget.value)); remember(''); }}>
            {data.hosts.map((h) => <option key={h.id} value={h.id}>{h.name}{!h.online && ' · offline'}</option>)}
          </select>
        </Field>
      )}
      {host?.online ? (
        <ScanPanel printer label="Printer IP address" button="Read printer" onCode={(code) => inspect(code)}
          paused={busy || !!review} closeCameraAfter={review} />
      ) : <Notice tone="warn">{host ? 'The print host is offline.' : <a href="/printer">Connect a print host first.</a>}</Notice>}
      <Problem text={problem ?? error} reveal />
      {busy ? <p role="status">Waiting for the print host…</p> : notice && <Notice tone="good">{notice}</Notice>}
      {!!data.printers.length && (
        <Section title={`Printers · ${data.printers.length}`} action={managed.length > 1 &&
          <button type="button" disabled={busy} onClick={() => resend(managed)}>Send again to all</button>}>
          <ul class="zq-list mt-3 grid gap-3">
            {data.printers.map((printer) => (
              <li key={printer.id} class={`${card} p-4`}>
                <PrinterInfo printer={printer} />
                <div class="buttons mt-2 gap-1">
                  <button type="button" class="px-2" disabled={busy} onClick={() => inspect(printer.address, printer.daemonId, false)}>Check</button>
                  <button type="button" class="px-2" disabled={busy} onClick={() => setReview({ serial: printer.serial, restore: false })}>
                    {printer.managed ? 'Edit setup' : 'Set up'}
                  </button>
                  {printer.managed && <>
                    <button type="button" class="px-2" disabled={busy} onClick={() => resend([printer])}>Send again</button>
                    <button type="button" class="link px-1" disabled={busy} onClick={() => setReview({ serial: printer.serial, restore: true })}>Restore</button>
                  </>}
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {selected && owner && review && (
        <Dialog title={review.restore ? 'Restore original settings' : 'Review setup'} focusNothing onClose={() => setReview(undefined)}>
          {(close, finish) => <Review printer={selected} host={owner} restore={review.restore} previous={previous} close={close}
            onDone={(status, profile) => {
              finish();
              remember(profile);
              setNotice(status.managed ? 'Settings read back. Turn the printer off and on to load the menu.' : 'Original settings read back. Restart the printer.');
              void reload();
            }} />}
        </Dialog>
      )}
    </main>
  );
}
