import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { canLend, loanLabel, type Borrower, type Loan } from '../shared/loans.js';
import { lotLabel, wholeYear } from '../shared/lots.js';
import { holderProblem } from '../shared/move.js';
import { fullName, nameOfPlace, nameWithShelf, tagged } from '../shared/names.js';
import type { Reference, Thing, ThingDetail } from '../shared/types.js';
import { accountId } from './account-storage.js';
import { api, NoConnection } from './api.js';
import { Dialog, useContent } from './dialog.js';
import { ThingPicker } from './finder.js';
import { describeContents, formatDate, today } from './format.js';
import { useAction, useRepeatedSave } from './hooks.js';
import { Icon } from './icons.js';
import { useOnce } from './server.js';
import { lotOptions } from './lot-fields.js';
import { RETURNED } from './returns.js';
import { usePortion } from './pages.js';
import { Choice, Field, isPlace, Name, Names, Problem } from './ui.js';
import { isOwn } from './rights.js';

const card = 'mt-4 rounded-md bg-surface wrap-anywhere';
const line = 'flex flex-wrap items-center gap-x-4';
const form = 'form wrap-anywhere [&_.entry_button]:flex-none';

interface BorrowerProps {
  value: Borrower;
  onChange: (borrower: Borrower) => void;
}

const isMe = (member: number | undefined) => member !== undefined && String(member) === accountId;

/** One field for a name and for somebody of the space. Only a tap on a member makes it them, never the same name. */
export function BorrowerField({ value, onChange }: BorrowerProps) {
  const { data: names = [] } = useOnce(['borrowers'], api.borrowers);
  const { data: space } = useOnce(['people'], api.household);
  const typed = value.borrower.trim().toLowerCase();
  const people = (space?.people ?? [])
    .map(({ id, name }): Required<Borrower> => ({ borrower: name, member: id }))
    .sort((a, b) => Number(isMe(b.member)) - Number(isMe(a.member)) || a.borrower.localeCompare(b.borrower));
  const choices: Borrower[] = [...people, ...names.filter((name) => !people.some(({ borrower }) => borrower === name)).map((borrower) => ({ borrower }))];
  const matches = choices.filter(({ borrower, member }) => borrower.toLowerCase().includes(typed) && (member !== undefined || borrower !== value.borrower));
  const { rows, more } = usePortion(typed, matches, 3);
  return (
    <>
      <Field label="Lend to">
        <input
          type="text"
          autocomplete="off"
          placeholder="Name"
          maxLength={100}
          required
          value={value.borrower}
          onInput={(event) => onChange({ borrower: event.currentTarget.value })}
        />
      </Field>
      {value.member !== undefined ? <small class="mt-1 flex items-center gap-1 [&>.icon]:size-4"><Icon name="account" />In this space</small> : matches.length > 0 && (
        <div class="buttons mt-2">
          {rows.map(({ borrower, member }) => (
            <button key={member ?? borrower} type="button" class="max-w-full px-3 [&>.icon]:size-4" onClick={() => onChange({ borrower, ...(member !== undefined && { member }) })}>
              {member !== undefined && <Icon name="account" />}{borrower}{isMe(member) && ' (you)'}
            </button>
          ))}
          {more}
        </div>
      )}
    </>
  );
}

export function LendButton({ detail, busy, onLend }: { detail: ThingDetail; busy: boolean; onLend: (detail: ThingDetail) => void }) {
  if (!detail.lendVersion || !canLend(detail.thing)) return null;
  return <button type="button" disabled={busy} onClick={() => onLend(detail)}>Lend to a friend</button>;
}

/** Keeps what was there when it was opened. */
export function LendDialog({ detail, onClose }: { detail: ThingDetail; onClose: () => void }) {
  return (
    <Dialog title={`Lend ${tagged(detail.thing)}`} onClose={onClose}>
      {(cancel, finish) => <LendForm detail={detail} cancel={cancel} finish={finish} />}
    </Dialog>
  );
}

interface FormProps {
  cancel: () => void;
  finish: () => void;
}

function useLoanSave(name: string, changed: boolean, finish: () => void) {
  const { busy, error, run } = useAction();
  const save = useRepeatedSave(name);
  const [uncertain, setUncertain] = useState(false);
  useContent({ isUnsaved: changed, isSending: busy });
  const submit = (work: (key: string) => Promise<unknown>) => run(async () => {
    try {
      await save(work);
      finish();
    } catch (failure) {
      setUncertain(failure instanceof NoConnection);
      dispatchEvent(new Event(RETURNED));
      throw failure;
    }
  });
  return { busy, error, locked: busy || uncertain, submit };
}

interface AmountProps {
  label: string;
  value: string;
  min: number;
  max: number;
  onChange: (amount: string) => void;
}

const validAmount = (value: string, min: number, max: number) =>
  value !== '' && Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max;

function Amount({ label, value, min, max, onChange }: AmountProps) {
  const amount = Number(value);
  return (
    <div class="field">
      <span>{label}</span>
      <div class={line}>
        <div class="stepper w-[11rem]">
          <button type="button" aria-label="Less" disabled={amount <= min} onClick={() => onChange(String(amount - 1))}>−</button>
          <input
            type="number"
            inputMode="numeric"
            aria-label={label}
            required
            min={min}
            max={max}
            value={value}
            onInput={(event) => onChange(event.currentTarget.value)}
          />
          <button type="button" aria-label="More" disabled={amount >= max} onClick={() => onChange(String(amount + 1))}>+</button>
        </div>
        {min === 0 && <button type="button" class="link" onClick={() => onChange('0')}>None back</button>}
      </div>
      {!validAmount(value, min, max) && <small class="text-bad">Enter a whole number from {min} to {max}.</small>}
    </div>
  );
}

function GoesAlong({ detail }: { detail: ThingDetail }) {
  const inside = [...detail.contents.filter((thing) => !thing.slot), ...(detail.slotContents ?? [])];
  if (!inside.length) return isPlace(detail.thing) ? <p>This bin is empty.</p> : null;
  return (
    <div class={`${card} px-4 py-3`}>
      <b>{detail.thing.loan ? 'Check what came back' : 'Everything inside goes too'}</b>
      <ul class="mt-2 max-h-[25dvh] space-y-1 overflow-auto">
        {inside.map((thing) => (
          <li key={thing.id}>
            {thing.quantity !== null && `${thing.quantity} × `}<Name of={thing} />
            {thing.contentCount > 0 && <small> · {describeContents(thing.contentCount)}</small>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function LendForm({ detail, cancel, finish }: FormProps & { detail: ThingDetail }) {
  const { thing } = detail;
  const [who, setWho] = useState<Borrower>({ borrower: '' });
  const [due, setDue] = useState('');
  const [note, setNote] = useState('');
  const [amount, setAmount] = useState('1');
  const [choice, setChoice] = useState('0');
  const lots = thing.lots?.filter((lot) => lot.quantity > 0) ?? [];
  const lot = lots[Number(choice)];
  const max = lot?.quantity ?? thing.quantity;
  const borrower = who.borrower.trim();
  const valid = !!borrower && (max === null || validAmount(amount, 1, max));
  const changed = Boolean(who.borrower || due || note || amount !== '1' || choice !== '0');
  const { busy, error, locked, submit } = useLoanSave('lend', changed, finish);
  const lend = () => submit((key) => api.lend(thing.id, {
    ...who,
    borrower,
    version: detail.lendVersion!,
    ...(due && { due: wholeYear(due) }),
    ...(note.trim() && { note: note.trim() }),
    ...(max !== null && { quantity: Number(amount) }),
    ...(lot && { lot }),
  }, key));
  return (
    <form
      class={form}
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) void lend();
      }}
    >
      <div inert={locked}>
        <BorrowerField value={who} onChange={setWho} />
        <GoesAlong detail={detail} />
        {lots.length > 1 ? (
          <div class={lotOptions}>
            <Choice
              label="Lot"
              value={choice}
              options={lots.map((each, index) => [String(index), `${each.quantity} left · ${lotLabel(each)}`])}
              onChange={setChoice}
            />
          </div>
        ) : lot && <p>{lotLabel(lot)}</p>}
        {max !== null && (
          <Amount label={lots.length > 1 ? 'How many to lend?' : `How many to lend? (${max} left)`} value={amount} min={1} max={max} onChange={setAmount} />
        )}
        <Field label="Return day (optional)">
          <input type="date" value={due} onInput={(event) => setDue(event.currentTarget.value)} />
        </Field>
        <Field label="What goes along? (optional)">
          <input type="text" placeholder="Charger, case…" maxLength={500} value={note} onInput={(event) => setNote(event.currentTarget.value)} />
        </Field>
      </div>
      <Problem text={error} reveal />
      <div class="buttons sticky">
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        <button type="submit" class="primary" disabled={busy || !valid}>{error ? 'Try again' : 'Lend'}</button>
      </div>
    </form>
  );
}

interface LoanProps {
  detail: ThingDetail;
  loan: Loan;
}

export function LoanPanel({ detail, loan, children }: LoanProps & { children: ComponentChildren }) {
  const { thing } = detail;
  const [returning, setReturning] = useState<LoanProps>();
  const { busy, error, run } = useAction();
  const undo = useRepeatedSave('undo loan');
  const root = thing.id === loan.root.id;
  const place = nameOfPlace(thing.path);
  return (
    <section class={`${card} p-4`}>
      <h2>{loanLabel(loan)}</h2>
      {loan.remaining !== undefined && (
        <p>
          <b>{loan.remaining} still out</b>
          {!!thing.quantity && <> · {thing.quantity} {place ? <>in <Names text={place} /></> : 'here'}</>}
          {loan.lot && <small class="block">{lotLabel(loan.lot)}</small>}
        </p>
      )}
      {loan.due && <small>{loan.due < today() ? 'Was due' : 'Due'} <time dateTime={loan.due}>{formatDate(loan.due)}</time></small>}
      {loan.note && <p class="whitespace-pre-line">{loan.note}</p>}
      <div class="buttons mt-3 items-baseline gap-x-5 gap-y-2">
        {root ? (
          <>
            <button type="button" class="primary" disabled={busy} onClick={() => setReturning({ detail, loan })}>It is back</button>
            {loan.remaining === loan.quantity && isOwn(loan.lender) && (
              <button type="button" class="link" disabled={busy} onClick={() => run(() => undo((key) => api.undoLoan(thing.id, { loan: loan.id }, key)))}>
                Undo loan
              </button>
            )}
          </>
        ) : (
          <a class="button" href={`/${loan.root.code}`}>Return <Name of={loan.root} /></a>
        )}
        {children}
      </div>
      <Problem text={error} reveal />
      {returning && (
        <Dialog title={`Return ${tagged(thing)}`} focusNothing onClose={() => setReturning(undefined)}>
          {(cancel, finish) => <ReturnForm {...returning} cancel={cancel} finish={finish} />}
        </Dialog>
      )}
    </section>
  );
}

function ReturnForm({ detail, loan, cancel, finish }: LoanProps & FormProps) {
  const { thing } = detail;
  const { remaining, home } = loan;
  const [place, setPlace] = useState<Reference | null>(home);
  const [choosing, setChoosing] = useState(false);
  const [amount, setAmount] = useState(String(remaining ?? 1));
  const [rest, setRest] = useState('keep');
  const valid = remaining === undefined || validAmount(amount, 0, remaining);
  const quantity = Number(amount);
  const missing = valid && remaining !== undefined ? remaining - quantity : 0;
  const writeOff = missing > 0 && (!quantity || rest === 'write');
  const changed = place !== home || quantity !== (remaining ?? 1);
  const { busy, error, locked, submit } = useLoanSave('return loan', changed, finish);
  const choose = (next: Thing | null) => {
    setPlace(next && { id: next.id, code: next.code, name: nameWithShelf(next) });
    setChoosing(false);
  };
  const save = () => submit((key) => api.returnLoan(thing.id, {
    loan: loan.id,
    to: quantity ? place?.id ?? null : null,
    ...(remaining !== undefined && { remaining, quantity, keepRest: missing > 0 && !writeOff }),
  }, key));
  return (
    <div class={form}>
      <div inert={locked}>
        {loan.note && <p>Went along: {loan.note}</p>}
        <GoesAlong detail={detail} />
        {remaining !== undefined && (
          <>
            <p>{remaining} with {loan.borrower}{loan.lot && <small class="block">{lotLabel(loan.lot)}</small>}</p>
            <Amount label="How many came back?" value={amount} min={0} max={remaining} onChange={setAmount} />
            {missing > 0 && quantity > 0 && (
              <Choice
                label={`What about the other ${missing}?`}
                value={rest}
                onChange={setRest}
                options={[['keep', `Keep with ${loan.borrower}`], ['write', 'Write off']]}
              />
            )}
          </>
        )}
        {quantity > 0 && (
          <>
            <div class={`${line} mt-4 justify-between`}>
              <b>{place ? <>Put back in <Name of={place} /></> : isPlace(thing) ? 'On its own' : 'No location recorded'}</b>
              <button type="button" class="link" onClick={() => setChoosing(!choosing)}>
                {choosing ? 'Keep this place' : 'Change place'}
              </button>
            </div>
            {choosing ? (
              <>
                <ThingPicker
                  places
                  label="Place or asset"
                  check={(candidate) =>
                    candidate.loan || candidate.id === thing.id || candidate.path.some((node) => node.id === thing.id)
                      ? { text: `${fullName(candidate)} is lent out.` }
                      : holderProblem(candidate)
                  }
                  onPick={choose}
                />
                {isPlace(thing) && place && <button type="button" class="wide" onClick={() => choose(null)}>Let it stand on its own</button>}
              </>
            ) : !!thing.quantity && valid && (
              <p>
                {thing.parent !== (place?.id ?? null)
                  ? <>Move the other {thing.quantity} here too. </>
                  : <>{thing.quantity} here + {quantity} back = </>}
                <b>{thing.quantity + quantity} together</b>
              </p>
            )}
          </>
        )}
        {writeOff && <p>{missing} will not go back into stock. This closes the loan.</p>}
      </div>
      <Problem text={error} reveal />
      <div class="buttons sticky">
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        <button type="button" class={writeOff ? 'danger' : 'primary'} disabled={busy || !valid || (choosing && quantity > 0)} onClick={save}>
          {error ? 'Try again' : writeOff ? `Write off ${missing}` : 'Put back'}
        </button>
      </div>
    </div>
  );
}
