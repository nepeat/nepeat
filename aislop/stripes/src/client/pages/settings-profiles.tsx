import { useRef, useState } from 'preact/hooks';
import { Actions, Field, panel } from '@aislop/frontend/parts';
import { exportProfile, importProfile, MAX_FILE, type Profile } from '../../settings/profiles.js';
import { columns } from '../parts.js';
import { Dialog } from './settings-dialogs.js';
import { addProfile, ask, keepProfiles, report, type State } from './settings-store.js';

function download(profile: Profile): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([exportProfile(profile)], { type: 'application/json' }));
  link.download = `${profile.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'profile'}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function EditDialog({ profile, profiles, close }: { profile: Profile; profiles: Profile[]; close: () => void }) {
  const [name, setName] = useState(profile.name);
  const [note, setNote] = useState(profile.note);
  return <Dialog title="Edit profile" close={close}>
    <form class="grid gap-3" onSubmit={event => {
      event.preventDefault();
      if (name.trim() && keepProfiles(profiles.map(one => one.key === profile.key ? { ...one, name: name.trim(), note } : one))) close();
    }}>
      <Field label="Name"><input value={name} maxLength={100} required onInput={event => setName(event.currentTarget.value)} /></Field>
      <Field label="Note"><textarea value={note} maxLength={2000} onInput={event => setNote(event.currentTarget.value)} /></Field>
      <Actions class="justify-end">
        <button type="button" onClick={close}>Cancel</button>
        <button class="primary" disabled={!name.trim()}>Save</button>
      </Actions>
    </form>
  </Dialog>;
}

export function Profiles({ state, onApply, onCompare }: { state: State; onApply: (key: string) => void; onCompare: (key: string) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<Profile>();
  const { profiles } = state;
  const load = async (chosen: File) => {
    try {
      if (chosen.size > MAX_FILE) throw new Error('The file is too large');
      addProfile(importProfile(await chosen.text()));
    } catch (error) {
      report(error);
    }
  };
  const remove = async (profile: Profile) => {
    if (await ask({ title: 'Delete profile', body: <p>{profile.name}</p>, ok: 'Delete', danger: true })) keepProfiles(state.profiles.filter(one => one.key !== profile.key));
  };
  return <>
    <Actions>
      <button onClick={() => file.current?.click()}>Import file</button>
      <input ref={file} type="file" accept=".json,application/json" hidden onChange={event => {
        const chosen = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (chosen) void load(chosen);
      }} />
    </Actions>
    {profiles.length === 0 && <p>No profiles</p>}
    <ul class={columns}>
      {profiles.map(profile => <li key={profile.key} class={`${panel} wrap-anywhere`}>
        <h3>{profile.name}</h3>
        <small>{[new Date(profile.date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }), profile.model, profile.firmware, profile.serial, `${Object.keys(profile.values).length} values`].filter(Boolean).join(' · ')}</small>
        {profile.note && <p>{profile.note}</p>}
        <Actions>
          <button disabled={!state.values || state.writing} onClick={() => onApply(profile.key)}>Apply</button>
          <button onClick={() => onCompare(profile.key)}>Compare</button>
          <button onClick={() => setEditing(profile)}>Edit</button>
          <button onClick={() => download(profile)}>Export</button>
          <button onClick={() => void remove(profile)}>Delete</button>
        </Actions>
      </li>)}
    </ul>
    {editing && <EditDialog profile={editing} profiles={profiles} close={() => setEditing(undefined)} />}
  </>;
}
