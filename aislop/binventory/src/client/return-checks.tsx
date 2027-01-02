import { useEffect, useState } from 'preact/hooks';
import { loanLabel } from '../shared/loans.js';
import { daysLeft } from '../shared/lots.js';
import type { Arrival, Order } from '../shared/orders.js';
import type { ReturnCheck, ReturnCheckInput, TestResult, TestUnit } from '../shared/return-checks.js';
import { isGone, type Overview } from '../shared/types.js';
import { api, NoConnection } from './api.js';
import { describeSerial, formatDate, STATE_NAMES } from './format.js';
import { useAction, useRepeatedSave } from './hooks.js';
import { useReloadLoss } from './reload.js';
import { Icon } from './icons.js';
import { RETURNED } from './returns.js';
import { queries, useServer } from './server.js';
import { Field, Name, Path, PendingPage, Problem, useTitle } from './ui.js';
import { ForWriters, useMayWrite } from './rights.js';

const labels = { untested: 'Untested', passed: 'Passed', problem: 'Problem' };
const time = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });

function left(date: string) {
  const days = daysLeft({ date });
  if (days < 0) return 'Window closed';
  if (days === 0) return 'Last day';
  return `${days} ${days === 1 ? 'day' : 'days'} left`;
}

export function Deadline({ date, checks }: { date: string; checks?: ReturnCheck[] }) {
  const pending = checks?.filter(({ result }) => result === 'untested').length ?? 0;
  const problems = checks?.filter(({ result }) => result === 'problem').length ?? 0;
  const counts = [pending && `${pending} untested`, problems && `${problems} ${problems === 1 ? 'problem' : 'problems'}`].filter(Boolean);
  return (
    <>
      <time dateTime={date}>{formatDate(date)}</time> · <strong>{left(date)}</strong>
      {!!checks?.length && <small class="block">{counts.join(' · ') || 'All passed'}</small>}
    </>
  );
}

const focusDate = (field: HTMLInputElement | null) => field?.focus();

export function ReturnDateField({ date, onChange }: { date?: string; onChange: (date: string) => void }) {
  const [open, setOpen] = useState(false);
  if (!date && !open) {
    return <button type="button" class="link" onClick={() => setOpen(true)}>Add a return date</button>;
  }
  return (
    <div class="beside">
      <Field label="Return by">
        <input type="date" ref={open ? focusDate : undefined} value={date ?? ''} onFocus={() => setOpen(true)} onInput={(event) => onChange(event.currentTarget.value)} />
      </Field>
      <button type="button" class="link" onClick={() => { onChange(''); setOpen(false); }}>Remove date</button>
    </div>
  );
}

export function ReturnAttention({ due }: { due: Overview['returns'] }) {
  if (!due) return null;
  return (
    <a href="/return-checks">
      <Icon name="check" />
      <span>
        <b>Return checks</b>
        <span>{due.orders} {due.orders === 1 ? 'order' : 'orders'} · {left(due.first)}</span>
      </span>
      <Icon name="chevron" />
    </a>
  );
}

/** A line of an order, with what arrived of it. */
export const lineCard = 'mt-3 rounded-md bg-surface p-[0.9rem] wrap-anywhere [&>h3]:m-0';
const spread = 'flex justify-between gap-2 wrap-anywhere';
const picture = 'mb-1 grid h-[5rem] w-[7rem] rounded-md bg-fill object-contain';
const outcome = { untested: undefined, passed: 'text-good', problem: 'text-bad' };
const chosen = { untested: '', passed: 'bg-good!', problem: 'bg-bad!' };

function CheckedBy({ check }: { check: TestResult }) {
  return check.by && check.at !== null ? <small>{check.by} · {time.format(check.at)}</small> : null;
}

export function CheckSummary({ check }: { check: TestResult }) {
  return (
    <span class="check-summary wrap-anywhere [&_small]:block">
      <b class={outcome[check.result]}>{labels[check.result]}</b>{check.note && ` · ${check.note}`}
      <CheckedBy check={check} />
    </span>
  );
}

function Unit({ unit }: { unit: TestUnit }) {
  return (
    <div class="min-w-0 wrap-anywhere [&>.path]:my-1">
      <a href={`/${unit.code}`}><Name of={unit} /></a>
      <strong class="block">{unit.type === 'consumable' ? `${unit.quantity} added` : unit.serialNumber || unit.oneOffKind || describeSerial(unit)}</strong>
      {unit.loan ? <small>{loanLabel(unit.loan)}</small> : unit.path.length ? <Path path={unit.path} links /> :
        <small>{isGone(unit.state) ? STATE_NAMES[unit.state] : 'No location recorded'}</small>}
    </div>
  );
}

export function ReturnChecksPage() {
  const { data, error } = useServer(queries.openReturns);
  useTitle('Return checks');
  if (!data) return <PendingPage error={error} />;
  return (
    <main>
      <h1>Return checks</h1>
      {!data.length && <p>Nothing left to check.</p>}
      {data.map((order) => (
        <section key={order.id}>
          <h2>Return by <Deadline date={order.returnBy} /></h2>
          <a class={`check-order min-h-touch items-center ${spread}`} href={`/orders/${order.id}`}>
            {[order.seller ?? 'Order', order.orderNumber].filter(Boolean).join(' · ')}
            <Icon name="chevron" />
          </a>
          <ul class="order-lines">
            {order.checks.map((check) => (
              <li key={check.arrival} class={lineCard}>
                {check.units.map((unit) => <Unit key={unit.id} unit={unit} />)}
                <CheckSummary check={check} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}

function Evidence({ order, check }: { order: Order; check: ReturnCheck }) {
  const files = [
    ...order.files.map((file) => ({ ...file, url: `/api/orders/${order.id}/files/${file.id}`, label: 'Receipt' })),
    ...check.units.flatMap((unit) => (unit.files ?? []).map((file) => ({
      ...file, url: `/files/${file.id}`, label: file.kind === 'receipt' ? 'Receipt' : 'Photo',
    }))),
  ];
  return (
    <div class="check-evidence mt-2 flex flex-wrap items-end gap-x-4 gap-y-1 rounded-md bg-ground p-3 wrap-anywhere">
      <strong class="w-full">{[order.seller, order.orderNumber && `Order ${order.orderNumber}`].filter(Boolean).join(' · ')}</strong>
      <p class="m-0 w-full">{check.note}</p>
      {files.map(({ id, url, label, contentType, name }) => (
        <a class="max-w-full pt-1 pb-2 text-sm" href={url} key={id} target="_blank" rel="noreferrer">
          {contentType.startsWith('image/') ? <img class={picture} src={url} alt="" loading="lazy" /> : <span class={`place-items-center font-bold ${picture}`}>PDF</span>}
          {label}{name.toLowerCase() !== label.toLowerCase() && ` · ${name}`}
        </a>
      ))}
    </div>
  );
}

type NoteDraft = { version: string; note: string };

function ResultButtons({ order, check }: { order: Order; check: ReturnCheck }) {
  const [draft, setDraft] = useState<NoteDraft>();
  useEffect(() => {
    if (draft && draft.version !== check.version && check.result === 'problem' && check.note === draft.note.trim()) setDraft(undefined);
  }, [check.version]);
  if (!useMayWrite()) return <CheckSummary check={check} />;
  return <ResultForm key={check.version} order={order} check={check} draft={draft} setDraft={setDraft} />;
}

function ResultForm({ order, check, draft, setDraft }: {
  order: Order; check: ReturnCheck; draft: NoteDraft | undefined; setDraft: (draft: NoteDraft | undefined) => void;
}) {
  const note = draft?.note ?? '';
  useReloadLoss(!!draft && note !== (check.note ?? '') && 'the note about the test result');
  const { busy, error, run } = useAction();
  const send = useRepeatedSave(`return check ${check.arrival}`);
  const save = (result: ReturnCheckInput['result']) => run(async () => {
    try {
      await send((key) => api.setReturnCheck(order.id, {
        arrival: check.arrival, version: draft?.version ?? check.version,
        ...(result === 'problem' ? { result, note } : { result }),
      }, key));
    } catch (failure) {
      if (failure instanceof NoConnection) dispatchEvent(new Event(RETURNED));
      throw failure;
    }
    setDraft(undefined);
  });
  return (
    <>
      <div class="check-buttons my-2 grid grid-cols-3 gap-1" role="group" aria-label="Test result">
        {(['untested', 'passed', 'problem'] as const).map((result) => (
          <button
            type="button" key={result} class={`px-1 ${check.result === result ? chosen[result] : 'border border-line bg-transparent'}`} aria-pressed={check.result === result} disabled={busy}
            onClick={() => {
              if (result === 'problem') {
                if (!draft) setDraft({ version: check.version, note: check.note ?? '' });
              } else if (result === check.result) setDraft(undefined);
              else void save(result);
            }}
          >
            {labels[result]}
          </button>
        ))}
      </div>
      <CheckedBy check={check} />
      {draft ? (
        <form onSubmit={(event) => { event.preventDefault(); void save('problem'); }}>
          <Field label="What went wrong?">
            <input autoFocus required maxLength={300} disabled={busy} value={note} onInput={(event) => setDraft({ ...draft, note: event.currentTarget.value })} />
          </Field>
          <div class="buttons">
            <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>Cancel</button>
            <button type="submit" class="primary" disabled={busy || !note.trim()}>Save problem</button>
          </div>
        </form>
      ) : check.result === 'problem' && <Evidence order={order} check={check} />}
      <Problem text={error} />
    </>
  );
}

export function CheckedArrivals({ order, line, busy, unlink }: {
  order: Order;
  line: number;
  busy: boolean;
  unlink: (arrival: Arrival) => Promise<void>;
}) {
  return (
    <ul aria-label="Arrived">
      {order.checks?.filter((check) => check.line === line).map((check) => (
        <li key={check.arrival} class="check-row mt-4 border-t border-line pt-3">
          {check.units.map((unit) => (
            <div class={`items-start ${spread}`} key={unit.id}>
              <Unit unit={unit} />
              <ForWriters><button type="button" class="link flex-none text-sm text-quiet" disabled={busy} aria-label={`Unlink ${unit.name}`} onClick={() => unlink(unit)}>
                Unlink
              </button></ForWriters>
            </div>
          ))}
          {check.units.length > 1 && <small>One result for this line</small>}
          <ResultButtons order={order} check={check} />
        </li>
      ))}
    </ul>
  );
}
