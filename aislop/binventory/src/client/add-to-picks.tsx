import { useState } from 'preact/hooks';
import { plainText, tagged } from '../shared/names.js';
import type { PickSummary } from '../shared/picks.js';
import { isBin, isGone, type Thing } from '../shared/types.js';
import { forAccount } from './account-storage.js';
import { api, Conflict, Refused } from './api.js';
import { Dialog, useContent } from './dialog.js';
import { labelNumbers, STATE_NAMES } from './format.js';
import { useAction } from './hooks.js';
import { useOnce } from './server.js';
import { Field, Name, Notice, Problem, Stepper } from './ui.js';
import './add-to-picks.css';
import { isOwn } from './rights.js';

const LAST = forAccount('last-pick-list');
let fallback: number | undefined;

export function rememberPickList(id: number) {
  try {
    localStorage.setItem(LAST, String(id));
    fallback = undefined;
  } catch {
    fallback = id;
  }
}

function lastPickList() {
  if (fallback !== undefined) return fallback;
  try {
    return Number(localStorage.getItem(LAST));
  } catch {
    return undefined;
  }
}

export const canAddToPicks = (thing: Thing) => !thing.loan && !isGone(thing.state) &&
  (isBin(thing) || thing.type === 'asset' || (thing.type === 'consumable' && thing.quantity !== null));

function unavailable(thing: Thing) {
  if (thing.loan) return `Lent to ${thing.loan.borrower}`;
  if (isGone(thing.state)) return STATE_NAMES[thing.state];
  if (!canAddToPicks(thing)) return 'Choose a bin, asset or counted consumable';
  if (thing.quantity === 0) return 'None left';
}

interface Selection {
  things: Thing[];
  added?: (id: number) => void;
}

const ADD = 'Add to pick list';

export function AddToPicks({ things, compact }: { things: Thing[]; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const eligible = things.filter(canAddToPicks);
  if (!eligible.length) return null;
  return (
    <>
      <button
        type="button"
        class={compact ? 'pick-shortcut col-start-2 min-h-[var(--line-height,var(--spacing-touch))] w-touch bg-transparent p-0 text-quiet outline-offset-[-3px] hover:bg-fill hover:text-ink' : undefined}
        aria-label={ADD}
        title={compact ? `${ADD}: ${plainText(tagged(eligible[0]!))}` : undefined}
        disabled={eligible.every((thing) => thing.quantity === 0)}
        onClick={() => setOpen(true)}
      >
        {compact ? (
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 5h16M3 11h9M3 17h6M17 12v9m-4.5-4.5h9" />
          </svg>
        ) : ADD}
      </button>
      {open && <AddPicksDialog things={things} close={() => setOpen(false)} />}
    </>
  );
}

interface DialogProps extends Selection {
  listId?: number;
  close: () => void;
}

export function AddPicksDialog({ close, ...props }: DialogProps) {
  const { data, error, reload } = useOnce(['pick lists'], api.pickLists);
  const [last] = useState(lastPickList);
  const lists = data?.filter((list) => list.closedAt === null && isOwn(list.creator)).sort((a, b) => Number(b.id === last) - Number(a.id === last));
  const closed = lists && props.listId !== undefined && !lists.some((list) => list.id === props.listId);
  const problem = closed ? 'This pick list is no longer open.' : error;
  return (
    <Dialog title={ADD} focusNothing onClose={close}>
      {(cancel) => lists && !closed ? (
        <PickForm key={props.listId} {...props} lists={lists} reload={reload} loadError={error} cancel={cancel} />
      ) : (
        <>
          {problem ? <Problem text={problem} /> : <p role="status">Loading…</p>}
          <div class="sticky buttons">
            <button type="button" onClick={cancel}>Cancel</button>
            {error && <button type="button" onClick={reload}>Try again</button>}
          </div>
        </>
      )}
    </Dialog>
  );
}

interface FormProps extends Omit<DialogProps, 'close'> {
  lists: PickSummary[];
  reload: () => Promise<void>;
  loadError: string | undefined;
  cancel: () => void;
}

type AddRequest = Parameters<typeof api.addPicks>;

const focusName = (field: HTMLInputElement | null) => field?.focus();

function PickForm({ things, lists, listId, reload, loadError, cancel, added }: FormProps) {
  const { busy, error, run } = useAction();
  const [retry, setRetry] = useState<AddRequest>();
  const initial = listId ?? lists[0]?.id;
  const [chosen, choose] = useState(initial);
  const [newList, setCreating] = useState(false);
  const creating = newList || !lists.length;
  const [name, setName] = useState('');
  const [amounts, setAmounts] = useState<Record<string, number>>({});
  const [saved, setSaved] = useState<number>();
  const list = creating ? undefined : lists.find(({ id }) => id === chosen);
  const changed = name !== '' || chosen !== initial || Object.values(amounts).some((amount) => amount !== 1);
  useContent({ isUnsaved: !saved && changed, isSending: busy });

  if (saved) return (
    <>
      <Notice tone="good">Added to <strong>{list?.name ?? name.trim()}</strong>.</Notice>
      <div class="sticky buttons">
        <button type="button" onClick={cancel}>Done</button>
        <a class="button primary" href={`/picks/${saved}`}>Open list</a>
      </div>
    </>
  );

  const rows = things.map((thing) => ({
    thing,
    reason: unavailable(thing) ?? (list?.entries.includes(thing.id) ? 'Already on this list' : undefined),
    other: lists.filter((each) => each !== list && each.entries.includes(thing.id)).map((each) => each.name),
  }));
  const items = rows.filter(({ reason }) => !reason).map(({ thing }) => ({ id: thing.id, quantity: amounts[thing.id] ?? 1 }));
  const tooMany = items.length > 500;
  const ready = !!retry || (!loadError && items.length > 0 && !tooMany && (creating ? name.trim() !== '' : !!list));
  const submit = () => run(async () => {
    if (!ready) return;
    const request: AddRequest = retry ?? [list ? { id: list.id } : { name: name.trim() }, items, crypto.randomUUID()];
    const { id } = await api.addPicks(...request).catch(async (failure: unknown) => {
      setRetry(failure instanceof Refused ? undefined : request);
      if (failure instanceof Conflict && list) await reload();
      throw failure;
    });
    rememberPickList(id);
    setSaved(id);
    added?.(id);
  });

  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      void submit();
    }}>
      <div inert={busy || !!retry || !!loadError}>
        {listId !== undefined && list ? <p class="wrap-anywhere">To <strong>{list.name}</strong></p> : (
          <div class="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
            {!creating ? (
              <Field label="Pick list">
                <select value={list?.id ?? ''} onChange={(event) => choose(Number(event.currentTarget.value))}>
                  {!list && <option value="" disabled>Choose a list</option>}
                  {lists.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}
                </select>
              </Field>
            ) : (
              <Field label="New list name">
                <input ref={focusName} value={name} maxLength={100} required onInput={(event) => setName(event.currentTarget.value)} />
              </Field>
            )}
            {lists.length > 0 && (
              <button type="button" onClick={() => setCreating(!creating)}>{creating ? 'Use existing' : 'New list'}</button>
            )}
          </div>
        )}
        {tooMany && <Problem text="Add up to 500 things at a time." />}
        <ul class="mt-4 divide-y divide-line rounded-md bg-surface">
          {rows.map(({ thing, reason, other }) => (
            <li key={thing.id} class="flex flex-wrap items-center justify-between gap-2 p-3 wrap-anywhere">
              <div class="[&>small]:block [&>small]:text-warn">
                <b><Name of={thing} /></b>
                {labelNumbers(thing).map(([label, value]) => <div key={label} class="text-sm">{label} <b>{value}</b></div>)}
                {reason && <small>{reason} · Not added</small>}
                {!reason && thing.state === 'in_use' && <small>In use</small>}
                {!reason && other.length > 0 && <small>Already on: {other.join(', ')}</small>}
              </div>
              {!reason && thing.quantity !== null && (
                <div class="flex flex-wrap items-center gap-2 [&>.stepper]:w-[10.5rem]">
                  <Stepper
                    label={`Quantity for ${plainText(tagged(thing))}`}
                    value={amounts[thing.id] ?? 1}
                    most={thing.quantity}
                    onChange={(amount) => setAmounts({ ...amounts, [thing.id]: amount })}
                  />
                  <small class="min-w-[4rem]">{thing.quantity} left</small>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
      <Problem text={loadError ?? error} reveal />
      <div class="sticky buttons">
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        {loadError ? (
          <button type="button" disabled={busy} onClick={() => run(reload)}>Try again</button>
        ) : list && !listId && !items.length && !retry ? (
          <a class="button" href={`/picks/${list.id}`}>Open list</a>
        ) : (
          <button type="submit" class="primary" disabled={!ready || busy}>
            {retry ? 'Try again' : creating ? 'Create and add' : things.length > 1 ? `Add ${items.length}` : 'Add'}
          </button>
        )}
      </div>
    </form>
  );
}
