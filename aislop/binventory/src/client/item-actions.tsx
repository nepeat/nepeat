import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { placeAddress } from '../shared/addresses.js';
import type { UndoNotes } from '../shared/inputs.js';
import { canMoveTogether, destinationProblem, nestedSelection } from '../shared/move.js';
import { fullName } from '../shared/names.js';
import { isUsedUp, type Thing } from '../shared/types.js';
import { AddPicksDialog, canAddToPicks } from './add-to-picks.js';
import { api, Refused } from './api.js';
import { Dialog, useContent } from './dialog.js';
import { ThingPicker } from './finder.js';
import { describeStock } from './format.js';
import { messageOf, useAction } from './hooks.js';
import { tell } from './moved.js';
import { blankNote, completeNote, NoteFields, noteOf } from './notes.js';
import { RETURNED } from './returns.js';
import { Name, Path, Problem, Whereabouts } from './ui.js';
import './item-actions.css';
import { ForWriters } from './rights.js';

export function SelectItems({ things, total }: { things: Thing[] | undefined; total?: number | undefined }) {
  const [selection, setSelection] = useState<{ choices: Thing[]; total: number | undefined; hasMatches: boolean }>();
  const [moving, setMoving] = useState(false);
  const [picking, setPicking] = useState<Thing[]>();
  const [noting, setNoting] = useState<Thing[]>();
  const [ticked, setTicked] = useState(new Set<string>());
  const available = things?.filter((thing) => !isUsedUp(thing) && (canMoveTogether(thing) || canAddToPicks(thing)));
  /** The list to choose from shows everything as it is by now, and without what is no longer in it. */
  const goBack = () => {
    if (selection) setSelection({ ...selection, choices: selection.choices.flatMap(({ id }) => available?.find((thing) => thing.id === id) ?? []) });
    setMoving(false);
  };
  const dismiss = () => {
    setSelection(undefined);
    setMoving(false);
    setPicking(undefined);
    setNoting(undefined);
    setTicked(new Set());
  };
  return (
    <>
      {available && available.length > 1 && (
        <button type="button" class="select-items ml-auto flex-none [.cat-brand>&]:bg-transparent [.cat-brand>&]:px-0 [.cat-brand>&]:underline [.cat-brand>&]:underline-offset-[0.2em]" onClick={() => setSelection({
          choices: available, total: things && total && total > things.length ? total : undefined,
          hasMatches: !!things?.some((thing) => !thing.closeMatch),
        })}>Select items</button>
      )}
      {noting ? (
        <Dialog key="note" title={`Add note to ${countItems(noting)}`} onClose={() => setNoting(undefined)}>
          {(close) => <NoteSelection items={noting} close={close} done={dismiss} />}
        </Dialog>
      ) : picking ? (
        <AddPicksDialog things={picking} close={() => setPicking(undefined)} added={(id) => {
          tell({ tone: 'good', text: 'Added to pick list.', link: { address: `/picks/${id}`, label: 'Open list' } });
          dismiss();
        }} />
      ) : selection && (
        <Dialog title={moving ? 'Move selected items' : 'Select items'} class="w-[min(46rem,100vw-1.5rem-var(--inset-left)-var(--inset-right))] [&_.buttons]:m-0 [&_.buttons_button]:flex-1" onClose={dismiss}>
          {(close, finish) => <ItemActions {...selection} moving={moving} goOn={() => setMoving(true)} goBack={goBack} close={close} finish={finish}
            ticked={ticked} setTicked={setTicked} pick={setPicking} note={setNoting} />}
        </Dialog>
      )}
    </>
  );
}

function ItemLine({ item }: { item: Thing }) {
  const numbers = [item.serialNumber, item.assetTag, describeStock(item), item.contentCount ? `${item.contentCount} inside` : ''].filter(Boolean);
  return (
    <span class="item-line flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5 wrap-anywhere [&>b]:font-condensed [&>span]:font-condensed [&>span]:tabular-nums">
      <b><Name of={item} /></b>
      {numbers.length > 0 && <span>{numbers.join(' · ')}</span>}
      {item.path.length > 0 && <Whereabouts thing={item} searchResult />}
      {item.closeMatch && <small class="ml-auto">Showing results for {item.closeMatch}</small>}
    </span>
  );
}

interface ActionsProps {
  choices: Thing[];
  hasMatches: boolean;
  total: number | undefined;
  ticked: Set<string>;
  setTicked: (ids: Set<string>) => void;
  pick: (items: Thing[]) => void;
  note: (items: Thing[]) => void;
  moving: boolean;
  goOn: () => void;
  goBack: () => void;
  close: () => void;
  finish: () => void;
}

function ItemActions({ choices, hasMatches, total, moving, goOn, goBack, close, finish, ticked, setTicked, pick, note }: ActionsProps) {
  const saving = useAction();
  const selected = choices.filter(({ id }) => ticked.has(id));
  const problem = selected.length > 300 ? 'Move up to 300 items at once.' :
    selected.every(canMoveTogether) ? nestedSelection(selected) : 'Stationary bins cannot move with a selection.';
  useContent({ isUnsaved: false, isSending: saving.busy });
  if (moving) return <MoveSelection items={selected} back={goBack} finish={finish} saving={saving} />;
  const matches = hasMatches ? choices.filter((item) => !item.closeMatch) : choices;
  const all = matches.every(({ id }) => ticked.has(id));
  const toggle = (id: string) => {
    const next = new Set(ticked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setTicked(next);
  };
  return (
    <>
      {(matches.length > 0 || selected.length > 0) && (
        <button type="button" class="link" onClick={() => setTicked(new Set(all ? [] : [...ticked, ...matches.map(({ id }) => id)]))}>
          {all ? 'Clear selection' : matches.length === choices.length ? `Select all ${matches.length}` : `Select all matches (${matches.length})`}
        </button>
      )}
      <ul class="ticks">
        {choices.map((item) => (
          <li key={item.id}>
            <label class="items-center gap-3! px-3! py-2! has-checked:bg-fill has-checked:shadow-[inset_4px_0_var(--label)]">
              <input type="checkbox" checked={ticked.has(item.id)} onChange={() => toggle(item.id)} />
              <ItemLine item={item} />
            </label>
          </li>
        ))}
      </ul>
      <div class="sticky">
        {total !== undefined && <div role="status">{selected.length} of {total} selected</div>}
        <Problem text={problem ?? undefined} />
        <div class="buttons grid grid-cols-2 min-[44rem]:grid-cols-4">
          <button type="button" onClick={close}>Cancel</button>
          <button type="button" disabled={!selected.some(canAddToPicks)} onClick={() => pick(selected)}>Add to pick list</button>
          <ForWriters><button type="button" disabled={!selected.length} onClick={() => note(selected)}>Add note</button></ForWriters>
          <button type="button" class="primary" disabled={!selected.length || !!problem} onClick={goOn}>
            Move ({selected.length})
          </button>
        </div>
      </div>
    </>
  );
}

const countItems = (items: Thing[]) => `${items.length} ${items.length === 1 ? 'item' : 'items'}`;

const SelectedItems = ({ items }: { items: Thing[] }) => (
  <ul class="ticks [&>li>.item-line]:items-center [&>li>.item-line]:gap-x-3 [&>li>.item-line]:px-3 [&>li>.item-line]:py-2">
    {items.map((item) => <li key={item.id}><ItemLine item={item} /></li>)}
  </ul>
);

async function undoNotes(input: UndoNotes, key: string) {
  tell(undefined);
  try {
    await api.noteItems(input, key);
    tell({ tone: 'good', text: 'Note undone.' });
  } catch (failure) {
    const retry = failure instanceof Refused ? {} : { undo: () => void undoNotes(input, key) };
    tell({ tone: 'bad', text: messageOf(failure), stays: true, ...retry });
    dispatchEvent(new Event(RETURNED));
  }
}

function NoteSelection({ items, close, done }: { items: Thing[]; close: () => void; done: () => void }) {
  const [draft, change] = useState(blankNote);
  const [key] = useState(() => crypto.randomUUID());
  const { busy, error, run } = useAction();
  useContent({ isUnsaved: !!draft.text || draft.ai || draft.critical, isSending: busy });
  const submit = () => run(async () => {
    const undo = await api.noteItems({ items: items.map(({ id }) => id), note: noteOf(draft) }, key);
    const undoKey = crypto.randomUUID();
    tell({ tone: 'good', text: `Added note to ${countItems(items)}.`, undo: () => void undoNotes(undo, undoKey) });
    done();
  });
  return (
    <form class="form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <NoteFields note={draft} change={change} />
      <SelectedItems items={items} />
      <Problem text={error} reveal />
      <div class="buttons sticky">
        <button type="button" disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" class="primary" disabled={busy || !completeNote(draft)}>Save note</button>
      </div>
    </form>
  );
}

const reviewed = ({ id, path }: Thing) => ({ id, path: path.map((node) => node.id) });

interface MoveProps {
  items: Thing[];
  back: () => void;
  finish: () => void;
  saving: ReturnType<typeof useAction>;
}

function MoveSelection({ items, back, finish, saving }: MoveProps) {
  const [to, setTo] = useState<Thing>();
  const [key] = useState(() => crypto.randomUUID());
  const { busy, error, run } = saving;
  const step = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = step.current!;
    const dialog = root.closest('dialog')!;
    dialog.scrollTop = 0;
    (root.querySelector('input') ?? dialog).focus({ preventScroll: true });
  }, [to]);
  const check = (place: Thing) => {
    for (const item of items) {
      const problem = destinationProblem(item, place);
      if (problem) return problem.tiers ? problem : { text: problem.text };
    }
    return null;
  };
  const count = countItems(items);
  const move = (destination: Thing) => run(async () => {
    await api.moveItems({
      items: items.map((item) => ({ ...reviewed(item), state: item.state, sighting: item.sighting, lastSeenAt: item.lastSeenAt })),
      to: reviewed(destination),
    }, key).catch((failure: unknown) => {
      // It was refused because something is different from what this page shows.
      if (failure instanceof Refused) dispatchEvent(new Event(RETURNED));
      throw failure;
    });
    tell({ tone: 'good', text: `Moved ${count} to ${fullName(destination)}.`, link: { address: placeAddress(destination.code), label: 'Open' } });
    finish();
  });
  return (
    <div ref={step}>
      {to ? (
        <>
          <h3>Move {count} to <Name of={to} />?</h3>
          {to.path.length > 0 && <Path path={to.path} />}
          <SelectedItems items={items} />
        </>
      ) : (
        <ThingPicker places label={`Where to move ${count}`} check={check} onPick={setTo} />
      )}
      <div class="sticky">
        <Problem text={error} />
        <div class="buttons">
          <button type="button" disabled={busy} onClick={() => to ? setTo(undefined) : back()}>Back</button>
          {to && <button type="button" class="primary" disabled={busy} onClick={() => move(to)}>Move {count}</button>}
        </div>
      </div>
    </div>
  );
}
