import { useState } from 'preact/hooks';
import type { GatherAction } from '../shared/gather.js';
import { wholeYear } from '../shared/lots.js';
import { holderProblem } from '../shared/move.js';
import { fullName } from '../shared/names.js';
import type { PickList } from '../shared/picks.js';
import type { Thing } from '../shared/types.js';
import { api } from './api.js';
import { ThingPicker } from './finder.js';
import { useAction } from './hooks.js';
import { useReloadLoss } from './reload.js';
import { useOnce } from './server.js';
import { Icon } from './icons.js';
import { BorrowerField } from './loans.js';
import { Field, Names, Notice, Problem } from './ui.js';
import type { Borrower } from '../shared/loans.js';
import { isOwn, mayWrite } from './rights.js';

export const actions = {
  move: 'Move to a place',
  lend: 'Lend to a friend',
  in_use: 'Mark in use',
  for_sale: 'Put on “To sell”',
  nothing: 'Leave inventory unchanged',
};

const rows = 'mt-3 divide-y divide-line rounded-md bg-surface *:p-3';

interface Props {
  list: PickList;
  close: () => void;
}

function Review({ list, action, back, close }: Props & { action: GatherAction; back: () => void }) {
  const { data, error } = useOnce(['picks', list.id, action], () => api.previewPicks(list.id, list.revision, action));
  const save = useAction();
  const [key] = useState(() => crypto.randomUUID());
  const left = list.entries.filter((entry) => entry.requested > entry.gathered).length;
  return (
    <>
      <Problem text={error ?? save.error} />
      {data && (
        <>
          <ul class={rows}>
            {data.lines.map((line) => <li key={line}><Names text={line} /></li>)}
          </ul>
          <p>{left ? `${left} ${left === 1 ? 'entry stays' : 'entries stay'} on the list.` : 'This closes the list.'} You can undo this step.</p>
        </>
      )}
      <div class="buttons sticky">
        <button disabled={save.busy} onClick={back}>Change action</button>
        {data && (
          <button class="primary" disabled={save.busy} onClick={() => void save.run(async () => {
            await api.changePick(list.id, { kind: 'finish', action, revision: list.revision, version: data.version }, key);
            close();
          })}>Confirm finish</button>
        )}
      </div>
    </>
  );
}

export function FinishPicks({ list, close }: Props) {
  const [kind, setKind] = useState<GatherAction['kind']>();
  const [place, setPlace] = useState<Thing>();
  const [who, setWho] = useState<Borrower>({ borrower: '' });
  const borrower = who.borrower.trim();
  const [due, setDue] = useState('');
  const [note, setNote] = useState('');
  const [review, setReview] = useState(false);
  useReloadLoss(!!(borrower || due || note) && 'the loan details you entered');
  useReloadLoss(!!place && 'the destination for the gathered items');
  const count = list.entries.filter((entry) => entry.gathered).length;
  const action: GatherAction | undefined = kind === 'move' ? place && { kind, to: place.id }
    : kind === 'lend' ? review ? { kind, ...who, borrower, ...(due && { due: wholeYear(due) }), ...(note.trim() && { note: note.trim() }) } : undefined
    : kind && { kind };
  const reset = () => { setKind(undefined); setPlace(undefined); setReview(false); };
  return (
    <main class="wrap-anywhere">
      <div class="section-head">
        <small>{list.name}</small>
        <button class="link" onClick={close}>Cancel</button>
      </div>
      <h1>Finish {count} gathered {count === 1 ? 'entry' : 'entries'}</h1>
      {!kind && (
        <>
          <p>Nothing has changed in inventory yet. Choose an action to review.</p>
          <div class="mt-4 grid gap-2">
            {(['move', 'in_use', 'lend', 'for_sale', 'nothing'] as const).filter((choice) => choice !== 'for_sale' || mayWrite()).map((choice) => (
              <button key={choice} class="min-h-[3.5rem] justify-between bg-surface [&>.icon]:w-4 [&>.icon]:text-quiet" onClick={() => setKind(choice)}>{actions[choice]} <Icon name="chevron" /></button>
            ))}
          </div>
        </>
      )}
      {kind && <h2>{place ? <>Move to <Names text={fullName(place)} /></> : actions[kind]}</h2>}
      {kind === 'move' && !place && (
        <>
          <ThingPicker label="Find a place" camera places check={(thing) => {
            const problem = holderProblem(thing);
            return problem?.allow ? { text: problem.text } : problem;
          }} onPick={setPlace} />
          <button class="wide" onClick={() => setKind(undefined)}>Change action</button>
        </>
      )}
      {kind === 'lend' && !review && (
        <form class="form" onSubmit={(event) => { event.preventDefault(); if (borrower) setReview(true); }}>
          <BorrowerField value={who} onChange={setWho} />
          <Field label="Return day (optional)">
            <input type="date" value={due} onInput={(event) => setDue(event.currentTarget.value)} />
          </Field>
          <Field label="What goes along? (optional)">
            <input type="text" maxLength={500} value={note} onInput={(event) => setNote(event.currentTarget.value)} />
          </Field>
          <div class="buttons sticky">
            <button type="button" onClick={reset}>Change action</button>
            <button type="submit" class="primary" disabled={!borrower}>Review loan</button>
          </div>
        </form>
      )}
      {action && <Review list={list} action={action} back={reset} close={close} />}
    </main>
  );
}

export function FinishedPicks({ list }: { list: PickList }) {
  const { run, busy, error } = useAction();
  const [key, setKey] = useState(() => crypto.randomUUID());
  if (!list.finishes.length) return null;
  return (
    <section>
      <h2>Finished</h2>
      <Problem text={error} />
      {list.finishes.map(({ action, lines, marks, actor, finisher, at }, index) => (
        <div class="[&_small]:block" key={at}>
          <Notice tone="good">
            <b>{actions[action.kind]}</b>
            <small>{actor} · {new Date(at).toLocaleString()}</small>
            {index === 0 && isOwn(finisher) && (
              <button class="mt-3" disabled={busy} onClick={() => void run(async () => {
                await api.changePick(list.id, { kind: 'undo', revision: list.revision }, key);
                setKey(crypto.randomUUID());
              })}>Undo finish</button>
            )}
          </Notice>
          <details class="mt-3" open={list.closedAt !== null}>
            <summary>{marks.length} gathered</summary>
            <ul class={rows}>
              {marks.map((mark, i) => (
                <li key={mark.code}>
                  <Names text={lines[i] ?? mark.name} />
                  <small>{mark.quantity} gathered by {mark.by} · {new Date(mark.at).toLocaleString()}</small>
                </li>
              ))}
            </ul>
          </details>
        </div>
      ))}
    </section>
  );
}
