import { useEffect } from 'preact/hooks';
import type { Thing } from '../shared/types.js';
import { LotStock } from './lot-stock.js';
import { saveTaps, tap, tryAgain, type Tally } from './tally.js';

interface TakeOrStowProps {
  /** With what was tapped already. */
  thing: Thing;
  tally: Tally | undefined;
}

export function TakeOrStow({ thing, tally }: TakeOrStowProps) {
  return thing.lots ? <LotStock thing={thing} compact /> : <Taps thing={thing} tally={tally} />;
}

/** For one piece at a time, beside the link to the consumable. A larger amount is for its own page. */
function Taps({ thing, tally }: TakeOrStowProps) {
  const { id, name } = thing;
  useEffect(() => {
    const leave = () => saveTaps(id);
    document.addEventListener('visibilitychange', leave);
    return () => {
      document.removeEventListener('visibilitychange', leave);
      leave();
    };
  }, [id]);

  const left = `${thing.quantity} left`;
  const change = tally?.problem && tally.sent && `${tally.sent.by < 0 ? 'Take' : 'Stow'} ${Math.abs(tally.sent.by)}`;
  return (
    <>
      <div class="take-or-stow">
        {change ? (
          <button type="button" aria-label={`Try again: ${change}, ${name}`} disabled={tally.isSending} onClick={() => tryAgain(id)}>
            Try again
          </button>
        ) : (
          <>
            <button type="button" aria-label={`Take one ${name}, ${left}`} disabled={thing.quantity === 0} onClick={() => tap(thing, -1)}>
              Take
            </button>
            <button type="button" aria-label={`Stow one ${name}, ${left}`} onClick={() => tap(thing, 1)}>
              Stow
            </button>
          </>
        )}
        <span class="unseen" role="status">
          {tally && left}
        </span>
      </div>
      {change && (
        <p class="unsaved" role="alert">
          {change}: {tally.problem}
        </p>
      )}
    </>
  );
}
