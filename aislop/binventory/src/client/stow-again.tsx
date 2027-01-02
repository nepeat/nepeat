import { render, type ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { totalOf, wholeYear, type Lot } from '../shared/lots.js';
import { tagged } from '../shared/names.js';
import { isUsedUp, type Level, type Thing } from '../shared/types.js';
import { api, NoConnection } from './api.js';
import { Dialog, useContent } from './dialog.js';
import { useAction, useRepeatedSave } from './hooks.js';
import { LotEditor } from './lot-fields.js';
import { LotForm } from './lot-stock.js';
import { followTop } from './router.js';
import { useStowPlace } from './stow-place.js';
import { Choice, Problem, Stepper } from './ui.js';
import { mayWrite } from './rights.js';

interface Options {
  /** Where somebody is stowing. Without it, its last place is offered first. */
  into?: Thing | undefined;
  /** How many were typed already. */
  amount?: number | undefined;
  estimate?: string | undefined;
  level?: Level | undefined;
  /** Were typed already, with a number or a date. All of them are stowed at once, also if it had no lots before. */
  lots?: Lot[] | undefined;
  food?: boolean | undefined;
  /** What the lots are now, for adding a new one instead. */
  onLots?: (lots: Lot[]) => void;
  /** Offers to add something new that is called the same. */
  canAdd?: boolean;
  hasNewNote?: boolean;
  hasNewTags?: boolean;
}

interface FormProps extends Pick<Options, 'into' | 'amount' | 'level' | 'estimate'> {
  thing: Thing;
  cancel: () => void;
  finish: (saved: Thing) => void;
  children: ComponentChildren;
}

function SupplyForm({ thing, into, amount: typed, estimate, level: typedLevel, cancel, finish, children }: FormProps) {
  const { busy, error, run } = useAction();
  const save = useRepeatedSave(`stow ${thing.id}`);
  const first = typed || 1;
  const firstLevel = typedLevel === 'low' ? 'low' : 'plenty';
  const [amount, setAmount] = useState(first);
  const [level, setLevel] = useState<Exclude<Level, 'out'>>(firstLevel);
  const { field, to, isChoosing, isChanged } = useStowPlace(thing, into);
  const isCounted = !estimate && (thing.quantity !== null || !!typed);
  useContent({ isUnsaved: isChanged || amount !== first || level !== firstLevel, isSending: busy });
  const submit = () => run(async () =>
    finish(await save((key) => api.restock(thing.id, { ...(isCounted ? { add: amount, counted: true } : { level, estimate }), ...(to && { to }) }, key))));
  return (
    <div class="form">
      <div inert={busy}>
        {field}
        {estimate && <b>{estimate} to stow</b>}
        {isCounted ? (
          <div class="field">
            <span>How many to stow?</span>
            <Stepper label="to stow" value={amount} onChange={setAmount} />
          </div>
        ) : (
          <Choice label="How much is there?" value={level} options={[['plenty', 'Plenty'], ['low', 'Low']]} onChange={setLevel} />
        )}
      </div>
      <Problem text={error} reveal />
      {children}
      <div class="sticky buttons">
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        <button type="button" class="primary" disabled={busy || isChoosing} onClick={submit}>
          {error ? 'Try again' : isCounted ? `Stow ${amount}` : 'Stow'}
        </button>
      </div>
    </div>
  );
}

interface LotsProps extends Omit<FormProps, 'amount' | 'level'> {
  lots: Lot[];
  food: boolean;
  onLots: (lots: Lot[]) => void;
}

function LotsForm({ thing, into, lots, food, onLots, cancel, finish, children }: LotsProps) {
  const { busy, error, run } = useAction();
  const save = useRepeatedSave(`lots ${thing.id}`);
  const [uncertain, setUncertain] = useState(false);
  const [typed] = useState(lots);
  const { field, to, isChoosing, isChanged } = useStowPlace(thing, into);
  const total = totalOf(lots);
  useContent({ isUnsaved: isChanged || lots !== typed, isSending: busy });
  const submit = () => run(async () => {
    const tidy = lots.map((lot) => ({ ...lot, number: lot.number.trim(), date: wholeYear(lot.date) }));
    try {
      finish(await save((key) => api.restockLots(thing.id, { food, lots: tidy, ...(to && { to }) }, key)));
    } catch (failure) {
      // It may have arrived, so only the same can be sent again.
      setUncertain(failure instanceof NoConnection);
      throw failure;
    }
  });
  return (
    <div class="form">
      <div inert={busy || uncertain}>{field}</div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (total > 0 && !isChoosing) void submit();
        }}
      >
        <div inert={busy || uncertain}>
          <LotEditor lots={lots} food={food} warns onChange={onLots} />
        </div>
        <Problem text={error} reveal />
        {children}
        <div class="sticky buttons">
          <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
          <button type="submit" class="primary" disabled={total < 1 || busy || isChoosing}>
            {error ? 'Try again' : `Stow ${total}`}
          </button>
        </div>
      </form>
    </div>
  );
}

type Answer = Thing | 'new' | undefined;

export function StowAgain({ thing, canAdd, hasNewNote, hasNewTags, lots: typed, food = false, onLots, onAnswer, ...options }: Options & { thing: Thing; onAnswer: (answer: Answer) => void }) {
  const answer = useRef<Answer>(undefined);
  const [lots, setLots] = useState(typed);
  const change = (next: Lot[]) => {
    setLots(next);
    onLots?.(next);
  };
  return (
    <Dialog title={`Stow ${tagged(thing)}`} focusNothing onClose={() => onAnswer(answer.current)}>
      {(close, finish, isSending) => {
        const finishWith = (given: Answer) => {
          answer.current = given;
          finish();
        };
        const form = { ...options, thing, cancel: close, finish: finishWith };
        const other = canAdd && <>
          {(hasNewNote || hasNewTags) && <p class="notice notice-warn">Stowing the old item leaves out the new {hasNewNote && hasNewTags ? 'note and tags' : hasNewNote ? 'note' : 'tags'}.</p>}
          <button type="button" class="link" disabled={isSending} onClick={() => finishWith('new')}>Add a new one instead</button>
        </>;
        if (options.estimate && thing.lots) return <div class="form"><p>Stock with lots needs an exact quantity.</p>{other}</div>;
        if (lots) return <LotsForm {...form} lots={lots} food={food || !!thing.food} onLots={change}>{other}</LotsForm>;
        if (thing.lots && !thing.lots.length && !mayWrite()) return <p>Only writers can add a lot.</p>;
        return thing.lots
          ? <LotForm {...form} action="stow" lots={thing.lots}>{other}</LotForm>
          : <SupplyForm {...form}>{other}</SupplyForm>;
      }}
    </Dialog>
  );
}

/** Asks how many there are now of something that was used up, and where they go. */
export function stowAgain(thing: Thing, options: Options = {}): Promise<Answer> {
  const isClosed = followTop();
  const holder = document.createElement('div');
  document.body.append(holder);
  return new Promise((resolve) => {
    const finish = (answer: Answer) => {
      render(null, holder);
      holder.remove();
      void isClosed().then(() => resolve(answer));
    };
    render(<StowAgain {...options} thing={thing} onAnswer={finish} />, holder);
  });
}

/** Something that is used up and has this name or barcode already. */
export async function usedUpTwin(name: string, barcode = ''): Promise<Thing | undefined> {
  for (const text of [barcode, name].map((each) => each.trim().toLowerCase())) {
    if (!text) continue;
    const twin = (await api.search(text)).find((thing) => isUsedUp(thing) && [thing.name, thing.barcode].some((own) => own.toLowerCase() === text));
    if (twin) return twin;
  }
  return undefined;
}
