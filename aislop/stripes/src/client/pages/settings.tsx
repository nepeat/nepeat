import { useEffect, useState } from 'preact/hooks';
import { Subtabs } from '../subtabs.js';
import { Glyph, paths } from '@aislop/frontend/icons';
import { Actions, Panel } from '@aislop/frontend/parts';
import { useLab } from '../lab.js';
import { Fault } from '../parts.js';
import { useRoute } from '../route.js';
import { Compare, NOW, type Sides } from './settings-compare.js';
import { ApplyDialog, Confirm, SaveDialog } from './settings-dialogs.js';
import { List } from './settings-list.js';
import { Profiles } from './settings-profiles.js';
import { canGoOn, canUndo, dismiss, follow, goOn, readScanner, undo, useStore } from './settings-store.js';
import { isCradle } from '../../data/catalogue.js';
import { MODEL, settingFor } from '../../settings/values.js';

const TABS = { '': 'All', profiles: 'Profiles', compare: 'Compare' };
const BACKUP = 'Before changes, ';

export function Settings() {
  const { scanner } = useLab();
  const [, second = ''] = useRoute();
  const state = useStore();
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState<{ key?: string }>();
  const [sides, setSides] = useState<Sides>({ a: NOW, b: '' });
  useEffect(() => follow(scanner), [scanner]);
  const current = second in TABS ? second : '';
  const ready = !!state.values && !state.writing && !state.reading;
  const backup = state.profiles.find(one => one.name.startsWith(BACKUP));
  const failed = state.results?.filter(one => one.status === 'failed' || one.status === 'not run' || one.status === 'skipped') ?? [];
  const written = state.results?.filter(one => one.status === 'written' || one.status === 'disconnected').length ?? 0;
  return <div class="grid grid-cols-1 gap-4">
    <Subtabs current={current} tabs={Object.entries(TABS).map(([key, name]) => [key, name, key ? `#settings/${key}` : '#settings'])} />
    <Actions>
      <button disabled={!state.scanner?.can.manage || state.writing || !!state.reading} onClick={() => void readScanner()}>Read again</button>
      <button disabled={!ready} onClick={() => setSaving(true)}>Save as profile</button>
      <button disabled={!ready || !state.profiles.length} onClick={() => setApplying({})}>Apply</button>
      <button disabled={!ready || !backup} onClick={() => setApplying({ key: backup!.key })}>Restore</button>
      <button disabled={!ready || !canUndo()} onClick={() => void undo()}>Undo</button>
    </Actions>
    {state.values && isCradle(state.values.get(MODEL)?.value) && <p class="font-semibold text-warn">These are the settings of the cradle. The scanner's own can only be changed with <a href="#codes">barcodes</a> in this USB mode.</p>}
    {state.reading && <label class="grid gap-1">Reading {state.reading.done}/{state.reading.all || '…'}<progress class="w-full accent-ink" max={state.reading.all || 1} value={state.reading.done} /></label>}
    {state.writing && <p role="status">Writing…</p>}
    {state.scanner && !state.scanner.can.manage && <Fault>No settings access</Fault>}
    {state.error && <Fault role="alert">{state.error}<button class="w-touch p-0" aria-label="Dismiss" onClick={dismiss}><Glyph path={paths.close} /></button></Fault>}
    {(state.left || state.results) && <Panel role="status">
      {state.left && <h3>USB disconnected, as expected</h3>}
      {state.results && <p>{written} written{failed.length ? `, ${failed.length} not written` : ''}</p>}
      {failed.length > 0 && <ul class="grid gap-1 wrap-anywhere">
        {failed.map(one => <li key={one.id}><b>{settingFor(one.id).name}</b> {one.message ?? 'Not run'}</li>)}
      </ul>}
      <Actions class="justify-end">
        <button onClick={dismiss}>Dismiss</button>
        {state.rest && <button class="primary" disabled={!ready || !canGoOn()} onClick={() => void goOn()}>Go on</button>}
      </Actions>
    </Panel>}
    {current === 'profiles' ? <Profiles state={state} onApply={key => setApplying({ key })} onCompare={key => { setSides({ a: key, b: state.values ? NOW : 'defaults' }); location.hash = '#settings/compare'; }} />
      : current === 'compare' ? <Compare state={state} sides={sides} choose={setSides} onApply={key => setApplying({ key })} />
      : <List state={state} />}
    {saving && <SaveDialog close={() => setSaving(false)} />}
    {applying && state.values && <ApplyDialog state={state} profiles={state.profiles} initial={applying.key} close={() => setApplying(undefined)} />}
    {state.question && <Confirm {...state.question} />}
  </div>;
}
