import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { useDismiss } from '@aislop/frontend/dialog';
import { command, settingById, type Setting } from '../../data/catalogue.js';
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

/** Barcodes that undo a change when the page cannot reach the scanner any more. */
export function WayBack({ old }: { old?: { label: string; code: string }[] }) {
  const codes = [
    ...old ?? [],
    ...['restore-defaults', 'host-snapi-imaging'].flatMap(key => {
      const found = command(key);
      return found ? [{ label: found.name, code: found.code }] : [];
    }),
  ];
  return <ul class="wayback">
    {codes.map(one => <li key={one.code}><b>{one.label}</b><Barcode text={one.code} setting label={one.label} /></li>)}
  </ul>;
}

export function confirmRisk(setting: Setting, before: number | string | number[]): Promise<boolean> {
  const old = setting.options?.find(one => one.value === before);
  return ask({
    title: setting.name,
    body: <>
      {setting.why && <p class="caution">{setting.why}</p>}
      {endsConnection(setting.risk) && <p class="caution">USB may disconnect</p>}
      <WayBack old={old?.code ? [{ label: old.label, code: old.code }] : undefined} />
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
  const risky = [...ids].map(settingFor).filter(one => one.risk !== 'none');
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
              {setting.risk !== 'none' && <small class="caution">{setting.why ?? 'Risk'}</small>}
            </span>
          </label>
        </li>;
      })}
    </ul>
    {absent > 0 && <small>{absent} not on this scanner</small>}
    {risky.length > 0 && <WayBack />}
    <div class="actions end">
      <button onClick={close}>Cancel</button>
      <button class={risky.length ? 'danger' : 'primary'} disabled={!ids.size || state.writing}
        onClick={() => { close(); void apply(profile!, { ids, unknown: true }); }}>Write {ids.size || ''}</button>
    </div>
  </Dialog>;
}
