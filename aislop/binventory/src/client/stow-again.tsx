import { render, type ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import type { Lot } from '../shared/lots.js';
import { tagged } from '../shared/names.js';
import { isUsedUp, type Level, type Thing } from '../shared/types.js';
import { api } from './api.js';
import { Dialog, useContent } from './dialog.js';
import { useAction, useRepeatedSave } from './hooks.js';
import { LotForm } from './lot-stock.js';
import { followTop } from './router.js';
import { useStowPlace } from './stow-place.js';
import { Choice, Problem, Stepper } from './ui.js';

interface Options {
  /** Where somebody is stowing. Without it, its last place is offered first. */
  into?: Thing | undefined;
  /** How many were typed already. */
  amount?: number | undefined;
  initialLot?: Lot | undefined;
  /** Offers to add something new that is called the same. */
  canAdd?: boolean;
}

interface FormProps extends Omit<Options, 'canAdd'> {
  thing: Thing;
  cancel: () => void;
  finish: (saved: Thing) => void;
  children: ComponentChildren;
}

function SupplyForm({ thing, into, amount: first = 1, cancel, finish, children }: FormProps) {
  const { busy, error, run } = useAction();
  const save = useRepeatedSave(`stow ${thing.id}`);
  const [amount, setAmount] = useState(Math.max(1, first));
  const [level, setLevel] = useState<Exclude<Level, 'out'>>('plenty');
  const { field, to, isChoosing, isChanged } = useStowPlace(thing, into);
  const isCounted = thing.quantity !== null;
  useContent({ isUnsaved: isChanged || amount !== Math.max(1, first) || level !== 'plenty', isSending: busy });
  const submit = () => run(async () =>
    finish(await save((key) => api.restock(thing.id, { ...(isCounted ? { add: amount } : { level }), ...(to && { to }) }, key))));
  return (
    <div class="form">
      <div inert={busy}>
        {field}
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

type Answer = Thing | 'new' | undefined;

export function StowAgain({ thing, canAdd, onAnswer, ...options }: Options & { thing: Thing; onAnswer: (answer: Answer) => void }) {
  const answer = useRef<Answer>(undefined);
  return (
    <Dialog title={`Stow ${tagged(thing)}`} focusNothing onClose={() => onAnswer(answer.current)}>
      {(close, finish, isSending) => {
        const finishWith = (given: Answer) => {
          answer.current = given;
          finish();
        };
        const form = { ...options, thing, cancel: close, finish: finishWith };
        const other = canAdd && <button type="button" class="link" disabled={isSending} onClick={() => finishWith('new')}>Add a new one instead</button>;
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
