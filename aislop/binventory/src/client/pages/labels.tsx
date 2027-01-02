import { isNamedBy, isSame } from '../../shared/codes.js';
import { isPlaceCode } from '../../shared/addresses.js';
import { settle } from '../../shared/match.js';
import { nestsIn, placesOf, type Nest } from '../../shared/tree.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { ThingPicker } from '../finder.js';
import { countLabels, describeTape } from '../format.js';
import { useAction, useDraft } from '../hooks.js';
import { isTicked, LabelChoice, turn, type Ticks } from '../printing/choice.js';
import { canPrintNow, Jobs, useLabelSender, useSentLabels } from '../printing/jobs.js';
import { SizeChoice } from '../printing/label.js';
import { PrinterPicker } from '../printing/picker.js';
import { Queue, useRemoval } from '../printing/queue.js';
import { MoreLabels, sendBar } from '../printing/more-labels.js';
import { navigate } from '../router.js';
import { own, useOnce, useOwn } from '../server.js';
import { Choice, Problem, Section, useTitle } from '../ui.js';
import { useLayout } from '../wide/use-wide.js';
import { ForWriters, mayWrite } from '../rights.js';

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
  const { data: session, error: sessionError, reload: retrySession } = useOnce(['session'], api.session);
  const { data, error } = useOwn(own(['labels', around, codes], async () => ({ asked, listed: await loadListed(wanted, around) })), 'asked', asked);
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

  const show = (next: string[]) => {
    const query = [around && `in=${around}`, next.length > 0 && `codes=${[...new Set(next)].join(',')}`].filter(Boolean).join('&');
    navigate(query ? `/labels?${query}` : '/labels', { replace: true });
  };
  const add = (thing: Thing) => {
    setChanged(turn(changed, [thing], true));
    if (!listed.some(({ id }) => id === thing.id)) show([...wanted, thing.code]);
  };
  const clear = () => {
    removal.clear();
    sender.clearPairs();
    setChanged({});
    navigate('/labels', { replace: true });
  };

  const sentLabels = useSentLabels(overview, busy ? [] : ids);
  const [mode, setMode] = useDraft<'inventory' | 'reprint' | 'custom'>('label mode', 'inventory');
  const action = useAction();
  const count = countLabels(things.length);
  const head = (
      <div class={`labels-head ${mode === 'custom' ? 'max-[56rem]:-order-2' : ''}`}>
        <header class="section-head">
          <h1 class="flex-1">Print labels</h1>
          <ForWriters><a href="/printer">Manage printers</a></ForWriters>
        </header>
        <Problem text={loadError} />
        <Problem text={error} />
        {isCurrent && !data.listed && (
          <Problem text="A label could not be matched. Clear the selection and choose the things to print." />
        )}
        <div inert={busy || action.busy}>
          <Choice label="Label" value={mode} onChange={setMode}
            options={[['inventory', 'Inventory'], ['reprint', 'Reprint'], ...(mayWrite() ? [['custom', 'Custom'] as const] : [])]} />
          <PrinterPicker {...sender.picker} />
        </div>
      </div>
  );
  const jobs = (
    <div class="labels-sent focus:outline-none" ref={sentLabels.section} tabIndex={-1}>
      {overview && <Jobs overview={overview} onChange={setOverview} onCancelAll={stop} moreJobs={sender.moreJobs} />}
    </div>
  );
  if (mode !== 'inventory') return (
    <main class={`labels-page ${mode === 'custom' ? 'max-[56rem]:flex max-[56rem]:flex-col' : ''}`}>
      {head}
      {printer && overview && <MoreLabels mode={mode} action={action} printer={printer} overview={overview}>{jobs}</MoreLabels>}
    </main>
  );
  return (
    <main class="labels-page">
      {head}

      <div class="labels-choice" inert={busy}>
        {printer?.media === 'tape' && <SizeChoice length={length} onLength={setLength} bigOnly={sender.bigOnly} />}
        {printer && sender.choice}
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
        {(wanted.length > 0 || around !== null) && (
          <div class="buttons">
            <button type="button" disabled={busy} onClick={clear}>
              Clear
            </button>
          </div>
        )}
      </div>

      <div class="labels-out max-[56rem]:contents">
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
            <Queue printer={printer} things={things} publicUrl={publicUrl} length={length} itemLabel={sender.itemLabel} designFor={sender.designFor} disabled={busy} removal={removal} />
          ) : (
            <p class="empty">{listed.length > 0 ? 'Nothing is chosen.' : 'Choose what to label.'}</p>
          )}
        </Section>
        <div class={`${sendBar} sticky`} hidden={things.length === 0 && !removal.message && !sentLabels.link && !sendError}>
          <div role="status">{(!busy && removal.message) || sentLabels.link}</div>
          <Problem text={sendError} />
          {printer && overview && overview.printers.length > 1 && things.length > 0 && (
            <small class="mb-1 block truncate">Printer: {printer.name}</small>
          )}
          {things.length > 0 && publicUrl && printer && (
            <div class="buttons mt-0 items-center">
              <p class="m-0 flex-1 whitespace-nowrap">
                <small>
                  {printer.media === '2x1' ? (
                    <>{unsent < things.length && !busy && `${countLabels(unsent)} left · `}2 × 1 in</>
                  ) : (
                    <>
                      {unsent < things.length && !busy ? `${countLabels(unsent)} left, about` : 'About'}{' '}
                      {describeTape((busy ? things.length : unsent) * length)}
                    </>
                  )}
                </small>
              </p>
              {sender.canStop && (
                <button type="button" onClick={stop}>
                  Stop
                </button>
              )}
              <button type="button" class="primary flex-[3_1_auto] px-2" disabled={busy || !isCurrent || sender.invalid || !!loadError} onClick={send}>
                {busy ? sender.retryStop ? 'Stopping…' : `Sending ${sent} of ${things.length}` : sender.retryStop ? 'Retry stop' : canPrintNow(printer) ? `Send ${count} to the printer` : `Send ${count}, to print later`}
              </button>
            </div>
          )}
        </div>
        {jobs}
      </div>
    </main>
  );
}
