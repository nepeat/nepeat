import { useRef } from 'preact/hooks';
import { isNamedBy, isSame } from '../../shared/codes.js';
import { isPlaceCode } from '../../shared/addresses.js';
import { settle } from '../../shared/match.js';
import { nestsIn, placesOf, type Nest } from '../../shared/tree.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { ThingPicker } from '../finder.js';
import { countLabels, describeTape } from '../format.js';
import { useAction, useDraft, useLive, useLoad } from '../hooks.js';
import { Icon } from '../icons.js';
import { isTicked, LabelChoice, turn, type Ticks } from '../printing/choice.js';
import { canPrintNow, Computers, describeJobs, extraJobs, Jobs, needsSomeone, useLabelSender } from '../printing/jobs.js';
import { LengthChoice } from '../printing/label.js';
import { PrinterPicker } from '../printing/picker.js';
import { Queue, useRemoval } from '../printing/queue.js';
import { navigate } from '../router.js';
import { isPlace, Problem, Section, useTitle } from '../ui.js';
import { useLayout } from '../wide/use-wide.js';

interface Listed {
  nests: Nest<Thing>[];
  /** What is ticked at first, where that is not up to the kind of place. */
  first: Ticks;
}

/** A place with all that is in it, and below it what was chosen one by one. Null when a code does not name one thing. */
async function loadListed(codes: readonly string[], around: string | null): Promise<Listed | null> {
  const bulk = codes.filter(isPlaceCode).length > LONG;
  const all = around !== null || bulk ? api.overview().then(({ places }) => places) : Promise.resolve([]);
  const byCode = bulk ? all.then((places) => new Map(places.map((place) => [place.code, place]))) : undefined;
  const [places, picked] = await Promise.all([
    all,
    Promise.all(codes.map(async (code) => {
      const exact = byCode && isPlaceCode(code) && (await byCode).get(code);
      return exact || settle(code, await api.scan(code), { host: location.host });
    })),
  ]);
  const chosen = picked.filter((thing) => thing !== null);
  const place = around === null ? undefined : places.find((each) => isNamedBy(around, each));
  if (chosen.length < picked.length || (around !== null && !place)) return null;
  const nests = place ? [{ place, inside: nestsIn(places, place.id) }] : [];
  const known = new Set(nests.flatMap(placesOf).map(({ id }) => id));
  for (const thing of chosen) {
    if (!known.has(thing.id)) nests.push({ place: thing, inside: [] });
    known.add(thing.id);
  }
  return { nests, first: { ...(place && { [place.id]: false }), ...Object.fromEntries(chosen.map(({ id }) => [id, true])) } };
}

/** On a phone, a longer list would push the queue far down. */
const LONG = 12;

interface LabelsPageProps {
  codes: string | null;
  /** The code of a place whose inside is listed. */
  around: string | null;
}

export function LabelsPage({ codes, around }: LabelsPageProps) {
  useTitle('Print labels');
  const wanted = codes ? [...new Set(codes.split(','))] : [];
  const asked = `${around} ${codes}`;
  const { data: session, error: sessionError, reload: retrySession } = useLoad(api.session, []);
  const { data, error } = useLive(async () => ({ asked, listed: await loadListed(wanted, around) }), [codes, around]);
  const isCurrent = data?.asked === asked;
  // What was listed before stays until the answer is there, so that the page does not jump.
  const { nests, first }: Listed = ((isCurrent || !error) && data?.listed) || { nests: [], first: {} };
  const [changed, setChanged] = useDraft<Ticks>('ticks', {});
  const ticks = { ...first, ...changed };
  const listed = nests.flatMap(placesOf);
  const isBeside = useLayout() !== 'phone';
  const things = listed.filter((thing) => isTicked(ticks, thing));

  const publicUrl = session?.publicUrl;
  const sender = useLabelSender(things, publicUrl, (id) => {
    if (things.some((thing) => thing.id === id)) setChanged((before) => ({ ...before, [id]: false }));
  });
  const { overview, setOverview, loadError, length, setLength, send, stop, unsent, busy, sent, jobs: ids, error: sendError } = sender;
  const { printer } = sender.picker;
  const removal = useRemoval(things, (some, isWanted) => setChanged((before) => turn(before, some, isWanted)));
  const { error: actionError, run } = useAction();

  const show = (next: string[]) => {
    const query = [around && `in=${around}`, next.length > 0 && `codes=${[...new Set(next)].join(',')}`].filter(Boolean).join('&');
    navigate(query ? `/labels?${query}` : '/labels', { replace: true });
  };
  const add = (thing: Thing) => {
    setChanged(turn(changed, [thing], true));
    if (!listed.some(({ id }) => id === thing.id)) show([...wanted, thing.code]);
  };
  const addAll = () =>
    run(async () => {
      const { places } = await api.overview();
      setChanged({});
      show([...wanted, ...places.filter(isPlace).map((place) => place.code)]);
    });
  const clear = () => {
    sender.clearPairs();
    setChanged({});
    navigate('/labels', { replace: true });
  };

  const sentLabels = useRef<HTMLDivElement>(null);
  const jobs = [...(overview?.jobs ?? []), ...extraJobs(overview)];
  const printed = jobs.filter(({ id, state }) => state === 'printed' && ids.includes(id)).length;
  const news = describeJobs(jobs) ?? (ids.length > 0 && !busy ? `${printed} of ${ids.length} printed` : undefined);
  const count = countLabels(things.length);
  return (
    <main class="labels-page">
      <div class="labels-head">
        <header class="section-head">
          <h1>Print labels</h1>
          <a href="/printer">Manage printers</a>
        </header>
        <Problem text={loadError} />
        <Problem text={error ?? actionError} />
        {isCurrent && !data.listed && (
          <Problem text="A label could not be matched. Clear the selection and choose the things to print." />
        )}
        <div inert={busy}>
          <PrinterPicker {...sender.picker} />
          {overview && printer?.connection === 'browser' && <Computers overview={overview} waits="The labels will wait for one." />}
        </div>
      </div>

      <div class="labels-choice" inert={busy}>
        {printer?.media === 'tape' && <LengthChoice length={length} onLength={setLength} />}
        <Problem text={sender.pairError} />
        {nests.length > 0 && (
          <LabelChoice
            nests={nests}
            ticks={ticks}
            onChange={setChanged}
            share={sender.share}
            bulk={sender.bulk}
            canHide={listed.length > LONG}
            isFolded={!isBeside && listed.length > LONG}
            disabled={busy}
          />
        )}
        <ThingPicker
          paused={busy}
          label="Code or name to label"
          check={(thing) => (things.some(({ id }) => isSame(id, thing.id)) ? { text: 'Already chosen.' } : null)}
          onPick={add}
        />
        <div class="buttons">
          <button type="button" disabled={busy} onClick={addAll}>
            Add every location and bin
          </button>
          {(wanted.length > 0 || around !== null) && (
            <button type="button" disabled={busy} onClick={clear}>
              Clear
            </button>
          )}
        </div>
      </div>

      <div class="labels-out">
        <Section title="Queue">
          {sessionError && things.length > 0 ? (
            <>
              <Problem text={`Could not prepare the labels. ${sessionError}`} />
              <button type="button" onClick={retrySession}>Try again</button>
            </>
          ) : (!data && !error) || (things.length > 0 && !publicUrl) ? (
            <p role="status">Loading labels…</p>
          ) : things.length > 0 && !printer ? (
            <p class="empty">Choose a printer to preview the labels.</p>
          ) : things.length > 0 && publicUrl && printer ? (
            <Queue printer={printer} things={things} publicUrl={publicUrl} length={length} designFor={sender.designFor} disabled={busy} removal={removal} />
          ) : (
            <p class="empty">{listed.length > 0 ? 'Nothing is chosen.' : 'Choose what to label.'}</p>
          )}
        </Section>
        <div class="send-bar sticky" hidden={things.length === 0 && !removal.message && !news && !sendError}>
          <div role="status">
            {(!busy && removal.message) ||
              (news && (
                <button
                  type="button"
                  class={`link ${needsSomeone(jobs) ? 'badge-bad' : ''}`}
                  onClick={() => {
                    sentLabels.current?.focus({ preventScroll: true });
                    sentLabels.current?.scrollIntoView();
                  }}
                >
                  Sent: {news}
                  <Icon name="chevron" />
                </button>
              ))}
          </div>
          <Problem text={sendError} />
          {printer && overview && overview.printers.length > 1 && things.length > 0 && (
            <small class="send-target">Printer: {printer.name}</small>
          )}
          {things.length > 0 && publicUrl && printer && (
            <div class="buttons">
              <p>
                <small>
                  {printer.media === '2x1' ? (
                    <>{unsent.length < things.length && !busy && `${countLabels(unsent.length)} left · `}2 × 1 in</>
                  ) : (
                    <>
                      {unsent.length < things.length && !busy ? `${countLabels(unsent.length)} left, about` : 'About'}{' '}
                      {describeTape((busy ? things : unsent).length * length)}
                    </>
                  )}
                </small>
              </p>
              {busy && (
                <button type="button" onClick={stop}>
                  Stop
                </button>
              )}
              <button type="button" class="primary" disabled={busy || !isCurrent || sender.invalid} onClick={send}>
                {busy ? `Sending ${sent} of ${things.length}` : canPrintNow(printer) ? `Send ${count} to the printer` : `Send ${count}, to print later`}
              </button>
            </div>
          )}
        </div>
        <div class="labels-sent" ref={sentLabels} tabIndex={-1}>
          {overview && <Jobs overview={overview} onChange={setOverview} onCancelAll={stop} />}
        </div>
      </div>
    </main>
  );
}
