import { useState } from 'preact/hooks';
import { splitPlan, type Split } from '../shared/slots.js';
import type { ThingDetail } from '../shared/types.js';
import { api } from './api.js';
import { Dialog, useContent } from './dialog.js';
import { useAction, useRepeatedSave } from './hooks.js';
import { SplitPicker } from './slots.js';
import { Choice, Name, Notice, Problem } from './ui.js';

interface SplitProps {
  data: ThingDetail;
  /** Loads the page again, so that the next change starts from this one. */
  refresh: () => Promise<void>;
  onClose: () => void;
}

export function SplitDialog({ data, refresh, onClose }: SplitProps) {
  return (
    <Dialog title={data.thing.split ? 'Change split' : 'Split bin'} onClose={onClose}>
      {(_, finish) => <SplitForm data={data} refresh={refresh} onClose={finish} />}
    </Dialog>
  );
}

function SplitForm({ data, refresh, onClose }: SplitProps) {
  const { thing, splitVersion, contents } = data;
  const [split, setSplit] = useState<Split | null>(thing.split ?? { axis: 'across', cuts: [3] });
  const [into, setInto] = useState('');
  const { busy, error, run } = useAction();
  const save = useRepeatedSave('split');
  useContent({ isUnsaved: false, isSending: busy });
  const { wanted, loose, keeping, leaving } = splitPlan(thing, contents, split);
  const renamed = keeping.filter(({ slot, position }) => slot.slot !== position && slot.name === slot.slot);
  const changed = split?.axis !== thing.split?.axis || split?.steps !== thing.split?.steps || split?.cuts.join() !== thing.split?.cuts.join();
  const submit = () => run(async () => {
    await save((key) => api.split(thing.id, { version: splitVersion!, split, ...(into && { into }) }, key));
    await refresh();
    onClose();
  });
  return (
    <div class="form">
      <SplitPicker value={split} color={thing.binColor} onChange={(next) => { setSplit(next); setInto(''); }} />
      {thing.binLook && split && <Notice tone="warn">Splitting this bin replaces the ammo case drawing.</Notice>}
      {!thing.split && split && (loose.length > 0 || thing.hasHiddenContents) && (
        <Choice
          label="Where should everything in the bin go?"
          value={into}
          onChange={setInto}
          options={[['', 'Stay loose'], ...wanted.map((slot) => [slot, slot] as const)]}
        />
      )}
      {thing.split && changed && (
        <Notice tone={leaving.length ? 'warn' : 'good'}>
          {leaving.map((slot) => (
            <p key={slot.id}>
              <Name of={slot} /> goes away. {(slot.contentCount > 0 || slot.hasHiddenContents) && 'Everything in it will be loose in the bin.'}
            </p>
          ))}
          {keeping.length > 0 && (
            <p>{leaving.length ? 'The other slots' : 'Existing slots'} keep their {renamed.length ? 'codes' : 'names, codes'} and contents.</p>
          )}
          {renamed.length > 0 && (
            <p>
              The numbers count from the front, so{' '}
              {new Intl.ListFormat('en').format(renamed.map(({ slot, position }) => `${slot.name} is now ${position}`))}.
            </p>
          )}
          {loose.length > 0 && <p>Loose things stay loose.</p>}
        </Notice>
      )}
      <Problem text={error} />
      <div class="sticky buttons">
        <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" class="primary" disabled={!changed || busy} onClick={submit}>
          {split ? 'Save split' : 'Remove split'}
        </button>
      </div>
    </div>
  );
}
