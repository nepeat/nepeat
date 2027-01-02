import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { isPackageField, PACKAGE_FIELDS } from '../shared/label-values.js';
import { dateLabel, lotKey, lotLabel, lotStatus, wholeYear, type Lot, type LotChange } from '../shared/lots.js';
import { tagged } from '../shared/names.js';
import { isGone, isUsedUp, type Thing } from '../shared/types.js';
import { api, Conflict, Refused } from './api.js';
import { lotWarning } from './date-hint.js';
import { Dialog, useContent } from './dialog.js';
import { useAction, useRepeatedSave } from './hooks.js';
import { useLabelPhotos } from './label-photos.js';
import { fillPackage, LotFields, lotOptions, newLot, packageValue, warningColor } from './lot-fields.js';
import { RETURNED } from './returns.js';
import { useStowPlace } from './stow-place.js';
import { Choice, Notice, Problem, Section, Whereabouts } from './ui.js';
import { sayUsedUp } from './used-up.js';
import { useMayWrite } from './rights.js';

const VERB = { take: 'Take', stow: 'Stow', count: 'Count', discard: 'Discard' };
const PAST = { best_by: 'Past best-by date', use_by: 'Past use-by date', expires: 'Expired' };

interface Selection {
  action: LotChange['action'];
  lots: Lot[];
}

interface StockProps {
  thing: Thing;
  compact?: boolean;
  busy?: boolean;
}

export function LotStock({ thing, compact = false, busy = false }: StockProps) {
  const [selection, setSelection] = useState<Selection>();
  const lots = thing.lots ?? [];
  const available = lots.filter((lot) => lot.quantity > 0);
  const isOut = isUsedUp(thing);
  const writes = useMayWrite();
  const buttons = (
    <div class={compact ? 'take-or-stow' : 'flex gap-2'}>
      <button
        type="button"
        class={compact || isOut ? undefined : 'primary'}
        aria-label={compact ? `Take ${thing.name}, ${thing.quantity} left` : undefined}
        disabled={busy || !available.length}
        onClick={() => setSelection({ action: 'take', lots: available })}
      >
        Take
      </button>
      <button
        type="button"
        class={isOut && !compact ? 'primary' : undefined}
        aria-label={compact ? `Stow ${thing.name}, ${thing.quantity} left` : undefined}
        disabled={busy || (!writes && !lots.length)}
        onClick={() => setSelection({ action: 'stow', lots })}
      >
        Stow
      </button>
    </div>
  );
  return (
    <>
      {compact ? buttons : (
        <Section title="Lots" action={buttons}>
          {!lots.length && <p class="empty">No lots yet.{writes && ' Stow some to add a lot.'}</p>}
          <ul class="lot-stock mt-3 divide-y divide-line rounded-md bg-surface">
            {lots.map((lot) => {
              const warning = lotWarning(lot);
              return (
                <li key={lotKey(lot)} class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 p-3 wrap-anywhere">
                  <div>
                    <b>{lot.quantity} left</b> · {warning ? <strong class={warningColor[warning.status]}>{warning.text}</strong> : dateLabel(lot)}
                    {lot.number && <small class="block">Lot {lot.number}</small>}
                  </div>
                  <div class="flex gap-2">
                    <button
                      type="button"
                      class="px-3"
                      aria-label={`Count ${lotLabel(lot)}`}
                      disabled={busy}
                      onClick={() => setSelection({ action: 'count', lots: [lot] })}
                    >
                      Count
                    </button>
                    {writes && <button
                      type="button"
                      class="px-3"
                      aria-label={`Discard ${lotLabel(lot)}`}
                      disabled={busy || !lot.quantity}
                      onClick={() => setSelection({ action: 'discard', lots: [lot] })}
                    >
                      Discard
                    </button>}
                  </div>
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      {selection && (
        <Dialog title={`${VERB[selection.action]} ${tagged(thing)}`} focusNothing onClose={() => setSelection(undefined)}>
          {(close, finish) => (
            <LotForm {...selection} thing={thing} cancel={close} finish={(saved) => {
              sayUsedUp(saved);
              finish();
            }} />
          )}
        </Dialog>
      )}
    </>
  );
}

interface FormProps extends Selection {
  thing: Thing;
  amount?: number | undefined;
  /** Where somebody is stowing. */
  into?: Thing | undefined;
  cancel: () => void;
  finish: (saved: Thing) => void;
  children?: ComponentChildren;
}

export function LotForm({ action, lots: original, thing, into, amount: first, cancel, finish, children }: FormProps) {
  const { busy, error, run } = useAction();
  const save = useRepeatedSave(`lot ${thing.id}`);
  const [pending, setPending] = useState<LotChange>();
  const [stale, setStale] = useState(false);
  const [latest, setLatest] = useState<Thing>();
  const writes = useMayWrite();
  const isNew = action === 'stow' && writes;
  const initial = isNew ? 'new' : lotKey(original[0]!);
  const [choice, choose] = useState(initial);
  const [fresh, setFresh] = useState(() => newLot(!!thing.food, 0));
  const lots = latest?.lots?.filter((lot) => {
    if (action === 'stow') return true;
    if (action === 'take') return lot.quantity > 0;
    return lotKey(lot) === choice && (action === 'count' || lot.quantity > 0);
  }) ?? original;
  const options: [string, string][] = lots.map((lot) => [lotKey(lot), `${lot.quantity} left · ${lotLabel(lot)}`]);
  if (isNew) options.unshift(['new', 'New lot']);
  // The notice below must not come and go as the field is left, because the button that is pressed would move away.
  const added = { ...fresh, number: fresh.number.trim(), date: wholeYear(fresh.date) };
  const key = choice === 'new' ? lotKey(added) : choice;
  const existing = lots.find((lot) => lotKey(lot) === key);
  const lot = existing ?? (choice === 'new' ? added : undefined);
  const status = lot && lotStatus(action === 'stow' ? { ...lot, quantity: 1 } : lot);
  const start = action === 'count' || action === 'discard' ? String(original[0]!.quantity) : String(first || 1);
  const [typed, setTyped] = useState(start);
  const amount = Number(typed);
  const min = action === 'count' ? 0 : 1;
  const max = lot && (action === 'take' || action === 'discard') ? lot.quantity : 1_000_000;
  const valid = !!lot && typed !== '' && Number.isInteger(amount) && amount >= min && amount <= max;
  const where = useStowPlace(latest ?? thing, into);
  const { to } = where;
  const changed = choice !== initial || typed !== start || Boolean(fresh.number || fresh.date) || where.isChanged;
  useContent({ isUnsaved: changed, isSending: busy });

  const review = () => run(async () => {
    const { thing: current } = await api.detail(thing.id);
    if (current.id !== thing.id || !current.lots || current.loan || isGone(current.state)) {
      throw new Error('This item is no longer available to adjust by lot.');
    }
    setLatest(current);
    setStale(false);
  });
  const fields = useRef<HTMLDivElement>(null);
  const submit = () => run(async () => {
    if (!lot || stale) return;
    // A date that is typed halfway has no value, and would be left out without a word.
    const mistake = fields.current!.querySelector<HTMLInputElement>('input:invalid');
    if (mistake) return void mistake.reportValidity();
    const input = pending ?? { action, lot, amount, ...(action === 'stow' && to && { to }) };
    try {
      finish(await save((key) => api.changeLot(thing.id, input, key)));
    } catch (failure) {
      setPending(failure instanceof Refused ? undefined : input);
      setStale(failure instanceof Conflict);
      dispatchEvent(new Event(RETURNED));
      throw failure;
    }
  });

  const label = action === 'count' ? 'New count' : `How many to ${action}?`;
  return (
    <div
      class="form wrap-anywhere"
      onKeyDown={(event) => {
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') event.stopPropagation();
      }}
    >
      <div ref={fields} inert={busy || !!pending || stale}>
        {latest && !(action === 'stow' && isUsedUp(latest)) && <Whereabouts thing={latest} />}
        {action === 'stow' && where.field}
        {!lot && <Notice tone="warn">This lot is no longer available.{options.length > 0 && ' Choose another lot.'}</Notice>}
        {options.length > 1 || (!lot && options.length > 0) ? (
          <div class={lotOptions}>
            <Choice label="Lot" options={options} value={choice} onChange={choose} />
          </div>
        ) : (
          !isNew && lot && <p>{options[0]![1]}</p>
        )}
        {choice === 'new' && (
          <>
            <LotFields lot={fresh} onChange={setFresh} />
            {existing && <p>This matches a lot with {existing.quantity} left. Stow adds to it.</p>}
            <PackagePhoto lot={fresh} food={!!thing.food} onChange={setFresh} />
          </>
        )}
        {lot && status && <Notice tone="warn">{status === 'past' ? PAST[lot.kind] : 'This date is coming up soon.'}</Notice>}
        <div class="field">
          <span>{label}</span>
          <div class="stepper" inert={!options.length}>
            <button type="button" aria-label="Less" disabled={amount <= min} onClick={() => setTyped(String(amount - 1))}>−</button>
            <input
              aria-label={label}
              type="number"
              inputMode="numeric"
              min={min}
              max={max}
              value={typed}
              onInput={(event) => setTyped(event.currentTarget.value)}
            />
            <button type="button" aria-label="More" disabled={amount >= max} onClick={() => setTyped(String(amount + 1))}>+</button>
          </div>
          {lot && !valid && <small class="text-bad">Enter a whole number from {min} to {max} for this lot.</small>}
        </div>
      </div>
      <Problem text={error} reveal />
      {children}
      <div class="sticky buttons">
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        {stale ? (
          <button type="button" class="primary" disabled={busy} onClick={review}>Review latest</button>
        ) : (
          <button type="button" class={action === 'discard' ? 'danger' : 'primary'} disabled={!valid || busy || where.isChoosing} onClick={submit}>
            {error ? 'Try again' : action === 'count' ? 'Save count' : `${VERB[action]}${valid ? ` ${amount}` : ''}`}
          </button>
        )}
      </div>
    </div>
  );
}

export function PackagePhoto({ lot, food, onChange, submit = 'Stow' }: {
  lot: Lot;
  food: boolean;
  onChange: (lot: Lot) => void;
  submit?: string;
}) {
  const label = useLabelPhotos({
    form: 'the lot form',
    photoPrompt: 'Read a package photo',
    readOnly: true,
    needs: PACKAGE_FIELDS,
    fields: PACKAGE_FIELDS,
    contentOf: (field) => isPackageField(field) ? packageValue(lot, field) : null,
    onDecide: ({ field, value, before }, wanted) => {
      if (isPackageField(field) && (wanted || packageValue(lot, field) === value)) {
        onChange(fillPackage(lot, field, wanted ? value : before ?? '', food));
      }
    },
    submit,
  });
  return label.panel;
}
