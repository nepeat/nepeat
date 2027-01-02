import { useEffect, useState } from 'preact/hooks';
import { canSuggest, settle } from '../shared/match.js';
import type { PickEntry, PickList } from '../shared/picks.js';
import type { Thing } from '../shared/types.js';
import { AddPicksDialog, canAddToPicks, rememberPickList } from './add-to-picks.js';
import { api } from './api.js';
import { loanLabel, loanProblem } from '../shared/loans.js';
import { ThingPicker } from './finder.js';
import { ago, STATE_NAMES } from './format.js';
import { useAction } from './hooks.js';
import { Icon } from './icons.js';
import { FinishedPicks, FinishPicks } from './pick-finish.js';
import { ListDialog } from './pick-lists.js';
import { dismissMark, queueMark, usePendingMarks } from './pick-queue.js';
import { PickDetails, PickStops } from './pick-stops.js';
import { RETURNED } from './returns.js';
import { queries, useServer } from './server.js';
import { ScanPanel } from './scanner.js';
import { Share } from './share.js';
import { Name, Names, Notice, PendingPage, Problem, ThingList, useTitle } from './ui.js';
import { isOwn, useMayWrite } from './rights.js';

function GatherScan({ found }: { found: (thing: Thing) => void }) {
  const [choices, setChoices] = useState<Thing[]>();
  const { run, error } = useAction();
  return (
    <>
      <ScanPanel label="Enter a code" closeCameraAfter={choices} onCode={(code) => run(async () => {
        const results = await api.search(code, canSuggest(code));
        const exact = settle(code, results, { host: location.host });
        if (exact && settle(code, results, { host: location.host, scanned: true }) === exact) found(exact);
        else setChoices(results);
      })} />
      <Problem text={error} />
      {choices && (
        <>
          <p role="status">{choices.length ? 'Choose the matching thing.' : 'No match. Check the code and try again.'}</p>
          <ThingList things={choices} showNumbers searchResult onChoose={found} />
        </>
      )}
    </>
  );
}

type Mode = 'scan' | 'add' | 'edit' | 'list';

export function PickListPage({ id }: { id: number }) {
  const { data: list, error, reload } = useServer(queries.pickList(id));
  const { run, error: problem } = useAction();
  const [mode, setMode] = useState<Mode>('list');
  const [details, setDetails] = useState<PickEntry>();
  const [other, setOther] = useState<Thing>();
  const [adding, setAdding] = useState<Thing>();
  const [review, setReview] = useState<PickList>();
  const writes = useMayWrite();
  const marks = usePendingMarks(id);
  const pending = new Set(marks.filter((m) => !m.refusal).map((m) => m.mark.id));
  useTitle(list?.name ?? 'Pick list');
  useEffect(() => {
    if (list?.closedAt === null) rememberPickList(id);
  }, [list?.closedAt, id]);
  const close = () => {
    setMode('list');
    setOther(undefined);
    setAdding(undefined);
    setDetails(undefined);
    setReview(undefined);
  };
  if (!list) return <PendingPage error={error} />;
  if (review) return <FinishPicks list={review} close={close} />;
  const closed = list.closedAt !== null;
  const mine = writes || isOwn(list.creator ?? null);
  const picked = list.entries.filter((entry) => entry.gathered > 0);
  const rest = list.entries.filter((entry) => !entry.gathered);
  const mark = (entry: PickEntry, quantity: number | null) => void run(async () => {
    queueMark(id, { kind: 'mark', id: entry.id, revision: entry.revision, quantity });
    close();
  });
  const scan = (thing: Thing) => {
    const entry = list.entries.find((entry) => entry.id === thing.id);
    close();
    if (!entry) setOther(thing);
    else if (thing.loan || entry.markedAt || entry.requested > 1 || pending.has(entry.id)) setDetails({ ...entry, thing });
    else mark(entry, 1);
  };
  const scanning = !closed && (mode === 'scan' || mode === 'add');
  const controls = { closed, pending, mark, open: setDetails };
  return (
    <main class="wrap-anywhere">
      <div class="-mt-2 flex items-center gap-4">
        <a class="inline-flex min-h-touch min-w-0 flex-1 items-center gap-2 text-quiet no-underline" href="/picks"><Icon name="back" /> Pick lists</a>
        {closed ? <small>Closed {ago(list.closedAt!)}</small> : (
          scanning ? <button class="link" onClick={close}>Cancel</button> : mine && (
            <>
              <button class="link" onClick={() => setMode('edit')}>Edit list</button>
              <button class="px-3" onClick={() => setMode('add')}><Icon name="add" /> Add</button>
            </>
          )
        )}
      </div>
      <div class="share-head">
        <h1>{list.name}</h1>
        <Share title={list.name} path={`/picks/${list.id}`} />
        {!closed && !!list.entries.length && <b class="tabular-nums" aria-live="polite">{picked.length} of {list.entries.length}</b>}
      </div>
      {!closed && !!list.entries.length && (
        <div class="mt-1 mb-2 flex h-[0.3rem] gap-[min(0.25rem,0.7%)] overflow-hidden rounded-sm bg-fill has-[:nth-child(41)]:gap-0" aria-hidden="true">
          {list.entries.map((entry, index) => <span key={entry.id} class={`flex-1 ${index < picked.length ? 'bg-label' : ''}`} />)}
        </div>
      )}
      <Problem text={problem ?? error} />
      {marks.map(({ key, refusal }) => refusal && (
        <Notice key={key} tone="warn">
          <Names text={refusal} /> <button class="link" onClick={() => { dismissMark(key); void reload(); }}>Dismiss</button>
        </Notice>
      ))}
      {pending.size > 0 && <p class="text-warn" role="status">Waiting to sync {pending.size} {pending.size === 1 ? 'mark' : 'marks'}. Not confirmed yet.</p>}
      {other && (
        <Notice tone="warn">
          <Name of={other} /> isn’t on this list.{' '}
          {other.loan ? loanLabel(other.loan) : !canAddToPicks(other) && (other.state === 'stored' ? 'Choose an asset, whole bin or counted consumable.' : STATE_NAMES[other.state])}
          {!other.loan && other.quantity === 0 && 'None left.'}
          <div class="buttons">
            {other.loan && <a class="button" href={`/${other.loan.root.code}`}>It is back</a>}
            {mine && canAddToPicks(other) && other.quantity !== 0 && <button onClick={() => setAdding(other)}>Add to this list</button>}
            <button onClick={close}>Dismiss</button>
          </div>
        </Notice>
      )}
      {scanning ? (
        mode === 'scan' ? <GatherScan found={scan} /> :
          <ThingPicker label="Find or scan a thing" camera paused={!!adding} check={loanProblem} onPick={setAdding} />
      ) : (
        <>
          {!list.entries.length && !closed && (
            <div class="empty">
              <p>This list is empty.{mine && ' Add things for anyone in this space to gather.'}</p>
              {mine && <button class="primary" onClick={() => setMode('add')}>Find or scan a thing</button>}
            </div>
          )}
          <PickStops entries={rest} {...controls} />
          {!!picked.length && (
            <details class="group mt-3" open={!rest.length}>
              <summary class="flex min-h-touch cursor-pointer items-center gap-2 font-semibold text-good [&::-webkit-details-marker]:hidden [&>.icon:last-child]:ml-auto [&>.icon:last-child]:w-4 group-open:[&>.icon:last-child]:rotate-90"><Icon name="check" /> {picked.length} gathered <Icon name="chevron" /></summary>
              <PickStops entries={picked} {...controls} />
            </details>
          )}
          <FinishedPicks list={list} />
          {!closed && !!list.entries.length && (
            <div class="buttons sticky mt-1">
              <button class="primary flex-[1.6]" onClick={() => setMode('scan')}><Icon name="scan" /> Scan an item</button>
              <button disabled={!picked.length || !!pending.size} onClick={() => setReview(list)}>Finish{picked.length > 0 && ` (${picked.length})`}</button>
            </div>
          )}
          <small>Created by {list.createdBy} · {ago(list.createdAt)}</small>
        </>
      )}
      {mode === 'edit' && !closed && <ListDialog list={list} close={close} />}
      {adding && <AddPicksDialog listId={id} things={[adding]} close={close} added={close} />}
      {details && (
        <PickDetails entry={details} close={close} mark={mark} readOnly={closed || pending.has(details.id)}
          remove={mine && (() => void run(async () => {
            close();
            try {
              await api.changePick(id, { kind: 'remove', id: details.id, revision: details.revision }, crypto.randomUUID());
            } catch (failure) {
              dispatchEvent(new Event(RETURNED));
              throw failure;
            }
          }))} />
      )}
    </main>
  );
}
