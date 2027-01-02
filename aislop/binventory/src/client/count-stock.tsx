import { useState } from 'preact/hooks';
import type { StockCount } from '../shared/inputs.js';
import type { Thing } from '../shared/types.js';
import { api, Conflict, Refused } from './api.js';
import { useContent } from './dialog.js';
import { useAction, useRepeatedSave } from './hooks.js';
import { RETURNED } from './returns.js';
import { Problem } from './ui.js';

const MOST = 1_000_000;

/** What the page says there is of something that is not counted by lot. */
export const shownCount = ({ estimate, quantity }: Thing) => estimate ?? quantity;

interface Props {
  thing: Thing;
  cancel: () => void;
  finish: (saved: Thing) => void;
}

/** Takes how many there really are. */
export function CountForm({ thing, cancel, finish }: Props) {
  const { busy, error, run } = useAction();
  const save = useRepeatedSave(`count ${thing.id}`);
  const [latest, setLatest] = useState(thing);
  const [stale, setStale] = useState(false);
  const [pending, setPending] = useState<StockCount>();
  const start = thing.quantity === null ? '' : String(thing.quantity);
  const [typed, setTyped] = useState(start);
  const count = Number(typed);
  const valid = typed !== '' && Number.isInteger(count) && count >= 0 && count <= MOST;
  useContent({ isUnsaved: typed !== start, isSending: busy });
  const review = () => run(async () => {
    const { thing: current } = await api.detail(thing.id);
    if (shownCount(current) === null || current.lots || current.loan) throw new Error('This item can no longer be counted here.');
    setLatest(current);
    setStale(false);
  });
  const submit = () => run(async () => {
    const input = pending ?? { count, was: shownCount(latest)! };
    try {
      finish(await save((key) => api.countStock(thing.id, input, key)));
    } catch (failure) {
      setPending(failure instanceof Refused ? undefined : input);
      setStale(failure instanceof Conflict);
      dispatchEvent(new Event(RETURNED));
      throw failure;
    }
  });
  return (
    <form class="form" onSubmit={(event) => {
      event.preventDefault();
      if (valid && !stale) void submit();
    }}>
      <div inert={busy || !!pending || stale}>
        <p>{shownCount(latest)} left</p>
        <div class="field">
          <span>New count</span>
          <div class="stepper">
            <button type="button" aria-label="Less" disabled={!valid || count <= 0} onClick={() => setTyped(String(count - 1))}>−</button>
            <input aria-label="New count" type="number" inputMode="numeric" min={0} max={MOST} value={typed} onInput={(event) => setTyped(event.currentTarget.value)} />
            <button type="button" aria-label="More" disabled={count >= MOST} onClick={() => setTyped(String(count + 1))}>+</button>
          </div>
          {typed !== '' && !valid && <small class="text-bad">Enter a whole number from 0 to {MOST}.</small>}
        </div>
      </div>
      <Problem text={error} reveal />
      <div class="sticky buttons">
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        {stale ? <button type="button" class="primary" disabled={busy} onClick={review}>Review latest</button>
          : <button type="submit" class="primary" disabled={!valid || busy}>{error ? 'Try again' : 'Save count'}</button>}
      </div>
    </form>
  );
}
