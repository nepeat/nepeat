import { useMemo, useState } from 'preact/hooks';
import type { PrintJob } from '../../shared/printing.js';
import { nestsIn, placesOf } from '../../shared/tree.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { Dialog, useContent } from '../dialog.js';
import { countLabels } from '../format.js';
import { useLoad } from '../hooks.js';
import { Notice, Problem } from '../ui.js';
import { isTicked, LabelChoice, type Ticks } from './choice.js';
import { canPrintNow, Computers, isStuck, Jobs, useAnswer, useLabelSender } from './jobs.js';

/** Prints the labels of a place and of the places in it, at any depth. */
export const PrintInsideDialog = ({ thing, onClose }: { thing: Thing; onClose: () => void }) => (
  <Dialog class="dialog-wide" title="Print labels" focusNothing onClose={onClose}>
    {(close) => <LabelsInside thing={thing} close={close} />}
  </Dialog>
);

const isOpen = ({ state }: PrintJob) => state !== 'printed' && state !== 'cancelled';

function describeTape(millimetres: number): string {
  const centimetres = Math.round(millimetres / 10);
  return centimetres < 100 ? `${centimetres} cm` : `${Number((centimetres / 100).toFixed(1))} m`;
}

function LabelsInside({ thing, close }: { thing: Thing; close: () => void }) {
  const { data: session, error: sessionError } = useLoad(api.session, []);
  // It is loaded once, so that nothing moves under the finger.
  const { data, error: placesError } = useLoad(api.overview, []);
  const nest = useMemo(() => ({ place: thing, inside: data ? nestsIn(data.places, thing.id) : [] }), [data]);
  const places = placesOf(nest);
  const [ticks, setTicks] = useState<Ticks>({ [thing.id]: false });
  const things = places.filter((place) => isTicked(ticks, place));

  const publicUrl = session?.publicUrl;
  const sender = useLabelSender(things, publicUrl);
  const { overview, setOverview, loadError, design, length, send, stop, unsent, busy, sent, jobs: ids, error } = sender;
  const { busy: isAnswering, error: answerError, answer } = useAnswer(setOverview);
  useContent({ isUnsaved: false, isSending: busy || isAnswering });
  const jobs = overview?.jobs ?? [];
  const problem = <Problem text={sessionError ?? placesError ?? error ?? answerError} />;
  const computers = overview ? <Computers overview={overview} waits="The labels will wait for one." /> : <Problem text={loadError} />;

  if (ids.length > 0 && !busy && !error) {
    const batch = jobs.filter(({ id }) => ids.includes(id)).reverse();
    const inTurn = [...batch.filter(isStuck), ...batch.filter((job) => !isStuck(job))];
    return (
      <>
        <div class="print-sent">
          {computers}
          {overview && <Jobs overview={{ ...overview, jobs: inTurn }} onChange={setOverview} />}
        </div>
        <div class="buttons sticky">
          <p role="status">
            {batch.filter(({ state }) => state === 'printed').length} of {countLabels(ids.length)} printed
          </p>
          <button type="button" onClick={close}>
            Close
          </button>
        </div>
      </>
    );
  }

  const open = jobs.filter((job) => isOpen(job) && places.some(({ id }) => id === job.thing.id));
  const waiting = open.filter(({ state }) => state === 'waiting');
  const left = busy ? things : unsent;
  return (
    <>
      <div class="print-inside">
        <div class="print-how">
          <div class="print-state">
            {computers}
            {open.length > 0 && !busy && (
              <Notice tone="warn">
                <p>
                  {countLabels(open.length)} from here {open.length === 1 ? 'was' : 'were'} sent before and not printed yet.
                </p>
                {waiting.length > 0 && (
                  <button type="button" disabled={isAnswering} onClick={() => answer('cancel', waiting)}>
                    Cancel {waiting.length === 1 ? 'it' : `the ${waiting.length} that wait`}
                  </button>
                )}
              </Notice>
            )}
          </div>
          {design}
        </div>
        {data && <LabelChoice nests={[nest]} ticks={ticks} onChange={setTicks} disabled={busy} />}
      </div>
      {problem}
      <div class="buttons sticky">
        <p role="status">
          {countLabels(left.length)}
          {left.length > 0 && <small>, about {describeTape(left.length * length)}</small>}
        </p>
        <button type="button" onClick={busy ? stop : close}>
          {busy ? 'Stop' : 'Close'}
        </button>
        <button type="button" class="primary" disabled={!publicUrl || left.length === 0} onClick={send}>
          {busy ? `Sending ${sent} of ${things.length}` : canPrintNow(overview) ? 'Send to the printer' : 'Send, to print later'}
        </button>
      </div>
    </>
  );
}
