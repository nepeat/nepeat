import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { useDismiss } from '@aislop/frontend/dialog';
import { command, riskOf, settingById, type Setting } from '../../data/catalogue.js';
import type { AttributeValue } from '../../protocol/types.js';
import { compare, valuesOf, type Profile } from '../../settings/profiles.js';
import { endsConnection } from '../../settings/settings.js';
import { IDENTITY_IDS, label, settingFor } from '../../settings/values.js';
import { Barcode } from '../barcode.js';
import { apply, ask, saveCurrent, type Question, type State } from './settings-store.js';

export function Dialog({ title, close, children }: { title: string; close: () => void; children: ComponentChildren }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useDismiss(close);
  useEffect(() => dialog.current?.showModal(), []);
  return <dialog ref={dialog} class="settings-dialog" aria-label={title} {...dismiss}>
    <h2>{title}</h2>
    {children}
  </dialog>;
}

export function Confirm({ title, body, ok, danger, answer }: Question) {
  return <Dialog title={title} close={() => answer(false)}>
    {body}
    <div class="actions end">
      <button onClick={() => answer(false)}>Cancel</button>
      <button class={danger ? 'danger' : 'primary'} onClick={() => answer(true)}>{ok}</button>
    </div>
  </Dialog>;
}

interface Return { label: string; code: string }

/** The barcodes that undo a value, in scanning order. */
function returns({ back, options }: Setting, before?: AttributeValue): Return[] {
  const steps = Array.isArray(back) ? back : [];
  const old = options?.find(one => one.value === before);
  return [
    ...steps.flatMap(([key, value]) => {
      const found = typeof key === 'string' ? command(key) : settingById(key)?.options?.find(one => one.value === value);
      return found?.code ? [{ label: 'name' in found ? found.name : found.label, code: found.code }] : [];
    }),
    ...(old?.code ? [{ label: old.label, code: old.code }] : []),
  ];
}

const OTHERWISE = { computer: 'No barcode undoes this, only this page', pair: 'Pair it again to undo this', trigger: 'Pull the trigger to undo this' };

function WayBack({ settings, before }: { settings: Setting[]; before: (id: number) => AttributeValue | undefined }) {
  const codes = settings.flatMap(one => returns(one, before(one.id)));
  const other = new Set(settings.flatMap(({ back }) => typeof back === 'string' ? [OTHERWISE[back]] : []));
  const usb = settings.some(one => endsConnection(one.risk));
  const snapi = usb ? command('host-snapi-imaging') : undefined;
  const all = [...codes, ...(snapi ? [{ label: snapi.name, code: snapi.code }] : [])];
  const unique = [...new Map(all.map(one => [one.code, one])).values()];
  return <>
    {[...other].map(one => <p key={one} class="caution">{one}</p>)}
    <ul class="wayback">
      {unique.map(one => <li key={one.code}><b>{one.label}</b><Barcode text={one.code} setting label={one.label} /></li>)}
    </ul>
  </>;
}

/** Whether a value deserves a question. A code type that is switched off can be switched on again here. */
export const grave = (setting: Setting, value: AttributeValue) =>
  riskOf(setting, value) !== 'none' && (setting.group !== 'Symbologies' || setting.mutes === true);

export function confirmRisk(setting: Setting, before: AttributeValue): Promise<boolean> {
  return ask({
    title: setting.name,
    body: <>
      {setting.why && <p class="caution">{setting.why}</p>}
      {endsConnection(setting.risk) && <p class="caution">USB may disconnect</p>}
      <WayBack settings={[setting]} before={() => before} />
    </>,
    ok: 'Write',
    danger: true,
  });
}

export function SaveDialog({ close }: { close: () => void }) {
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [serial, setSerial] = useState(false);
  return <Dialog title="Save as profile" close={close}>
    <form onSubmit={event => {
      event.preventDefault();
      if (name.trim() && saveCurrent({ name: name.trim(), note, serial })) close();
    }}>
      <label class="field">Name<input value={name} maxLength={100} required autoFocus onInput={event => setName(event.currentTarget.value)} /></label>
      <label class="field">Note<textarea value={note} maxLength={2000} onInput={event => setNote(event.currentTarget.value)} /></label>
      <label class="tick"><input type="checkbox" checked={serial} onChange={event => setSerial(event.currentTarget.checked)} />Serial number</label>
      <div class="actions end">
        <button type="button" onClick={close}>Cancel</button>
        <button class="primary" disabled={!name.trim()}>Save</button>
      </div>
    </form>
  </Dialog>;
}

/** The differences between a profile and the scanner, to pick from before writing. */
export function ApplyDialog({ state, profiles, initial, close }: { state: State; profiles: Profile[]; initial?: string; close: () => void }) {
  const [key, setKey] = useState(initial ?? profiles[0]?.key);
  const [picked, setPicked] = useState<ReadonlyMap<number, boolean>>(new Map());
  const profile = profiles.find(one => one.key === key);
  const values = state.values;
  const all = profile && values
    ? compare(valuesOf(profile), values).filter(one => one.a && !IDENTITY_IDS.has(one.id))
    : [];
  const rows = all.filter(one => one.b);
  const absent = all.length - rows.length;
  const chosen = (id: number) => picked.get(id) ?? settingById(id) !== undefined;
  const ids = new Set(rows.filter(one => chosen(one.id)).map(one => one.id));
  const risky = rows.filter(one => ids.has(one.id) && grave(settingFor(one.id), one.a!.value)).map(one => settingFor(one.id));
  return <Dialog title="Apply profile" close={close}>
    <label class="field">Profile
      <select value={key} onChange={event => { setKey(event.currentTarget.value); setPicked(new Map()); }}>
        {profiles.map(one => <option key={one.key} value={one.key}>{one.name}</option>)}
      </select>
    </label>
    {rows.length === 0 && <p>No differences</p>}
    <ul class="picks">
      {rows.map(({ id, a, b }) => {
        const setting = settingFor(id);
        return <li key={id}>
          <label class="tick">
            <input type="checkbox" checked={chosen(id)} onChange={event => setPicked(new Map(picked).set(id, event.currentTarget.checked))} />
            <span>
              <b>{setting.name}</b>
              <small>{label(setting, b!.value, b!.type)} → {label(setting, a!.value, b!.type)}</small>
              {riskOf(setting, a!.value) !== 'none' && <small class="caution">{setting.why ?? 'Risk'}</small>}
            </span>
          </label>
        </li>;
      })}
    </ul>
    {absent > 0 && <small>{absent} not on this scanner</small>}
    {risky.length > 0 && <WayBack settings={risky} before={id => values?.get(id)?.value} />}
    <div class="actions end">
      <button onClick={close}>Cancel</button>
      <button class={risky.length ? 'danger' : 'primary'} disabled={!ids.size || state.writing}
        onClick={() => { close(); void apply(profile!, { ids, unknown: true }); }}>Write {ids.size || ''}</button>
    </div>
  </Dialog>;
}
