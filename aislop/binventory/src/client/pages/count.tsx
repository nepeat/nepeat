import type { ComponentChildren } from 'preact';
import { forAccount } from '../account-storage.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { countQueue, difference, isExpectedIn, nextSighting, reviewedCount } from '../../shared/count.js';
import { destinationProblem, holderProblem, sourceProblem } from '../../shared/move.js';
import { fullName, nameWithShelf, placedName, tagged } from '../../shared/names.js';
import { isFrame } from '../../shared/drawers.js';
import { isUsedUp, type CountResult, type Thing } from '../../shared/types.js';
import { api, Refused } from '../api.js';
import { DateHint } from '../date-hint.js';
import { ask, DOUBLE_TAP } from '../dialog.js';
import { HolderNotice, ThingPicker } from '../finder.js';
import { ago } from '../format.js';
import { useAction, useRepeatedSave, useSaved } from '../hooks.js';
import { queries, useOnce, useServer } from '../server.js';
import { Icon, ThingIcon } from '../icons.js';
import { navigate } from '../router.js';
import { stowAgain } from '../stow-again.js';
import { Badges, Name, Names, Notice, Numbers, Path, PendingPage, Problem, Section, SlotLinks, Spot, Tag, ThingList, useTitle, Whereabouts } from '../ui.js';
import { scrollerOf } from '../wide/kept-place.js';
import { mayWrite, moveRefusal } from '../rights.js';

const waited = (place: Thing) => (place.lastCountedAt ? `Counted ${ago(place.lastCountedAt)}` : 'Never counted');

export function CountQueuePage() {
  useTitle('Count');
  const { data, error } = useServer(queries.overview);
  const [next, ...rest] = data ? countQueue(data.places) : [];
  return (
    <main class="lines">
      <h1>Count a bin</h1>
      <Problem text={error} />
      {next && (
        <div class="suggestion mt-4 rounded-md bg-surface p-4 wrap-anywhere">
          <p class="eyebrow mt-0">Waited longest</p>
          <h2>
            <Names text={fullName(next)} />
          </h2>
          <Whereabouts thing={next} />
          <p>{waited(next)} <DateHint place={next} /></p>
          <a class="button primary wide" href={`/count/${next.code}`}>
            Count {nameWithShelf(next)}
          </a>
        </div>
      )}
      <ThingPicker
        label="Code or name of another bin"
        check={holderProblem}
        onPick={(place) => navigate(`/count/${place.code}`)}
      />
      {rest.length > 0 && (
        <Section title="Then">
          <ul class="rows">
            {rest.map((place) => (
              <li key={place.id}>
                <a class="row" href={`/count/${place.code}`}>
                  <ThingIcon thing={place} />
                  <span class="row-main">
                    <span class="row-title">
                      <Name of={place} />
                    </span>
                    <Whereabouts thing={place} />
                    <span class="row-meta">
                      <Badges thing={place} />
                      <small>{waited(place)}</small>
                    </span>
                  </span>
                  <Icon name="chevron" />
                </a>
                <DateHint place={place} />
              </li>
            ))}
          </ul>
        </Section>
      )}
      {data && !next && <p class="empty">Nothing to count yet. Stow something first.</p>}
    </main>
  );
}

const Marks = ({ thing }: { thing: Thing | undefined }) =>
  thing ? (
    <div class="row-meta">
      <Numbers thing={thing} />
    </div>
  ) : null;

interface Submission {
  requestId: string;
  reviewed: ReturnType<typeof reviewedCount>;
}

interface Progress {
  startedAt: number;
  /** IDs. */
  seen: string[];
  extras: Thing[];
  pending?: Submission;
}
const NOTHING: Progress = { startedAt: 0, seen: [], extras: [] };

function StepTitle({ children }: { children: ComponentChildren }) {
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const heading = title.current!;
    scrollerOf(heading.closest('main')!).scrollTop = 0;
    heading.focus({ preventScroll: true });
  }, []);
  return <h1 tabIndex={-1} ref={title}>{children}</h1>;
}

function SaveCount({ disabled, submit }: { disabled: boolean; submit: () => void }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), DOUBLE_TAP);
    return () => clearTimeout(timer);
  }, []);
  return (
    <button type="button" class="primary" disabled={!ready || disabled} onClick={submit}>
      Save count
    </button>
  );
}

export function CountPage({ code }: { code: string }) {
  const openCamera = useRef<(() => void) | null>(null);
  const { data, error: loadError, reload } = useOnce([code], () => api.detail(code));
  const [progress, saveProgress] = useSaved<Progress>(`count:${code}`, NOTHING);
  const latest = useRef(progress);
  const [resume, setResume] = useState(progress.pending);
  const [toRecheck, setToRecheck] = useState<Thing[]>();
  const [message, setMessage] = useState<string>();
  const [reading, setReading] = useState(false);
  const [isAgain, setAgain] = useState(false);
  const [result, setResult] = useState<CountResult>();
  const { busy, error, run } = useAction();
  const save = useRepeatedSave('quick add');
  const place = data?.thing;
  useTitle(place ? `Count ${fullName(place)}` : 'Count');
  if (!data || !place) return <PendingPage error={loadError} />;
  if (result) return <Finished place={place} result={result} listed={data.contents} />;
  const startedAt = progress.startedAt || data.now;
  const keep = (next: Progress) => {
    latest.current = next;
    saveProgress(next);
  };
  const ticks = { startedAt, seen: progress.seen, extras: progress.extras };
  const submit = (pending: Submission) => run(async () => {
    keep({ ...ticks, pending });
    try {
      const input = { startedAt, seen: progress.seen, reviewed: pending.reviewed };
      setResult(await api.count(place.id, input, pending.requestId));
      localStorage.removeItem(forAccount(`count:${code}`));
    } catch (failure) {
      if (failure instanceof Refused) keep(ticks);
      throw failure;
    }
  });
  const restart = async () => {
    if (!(await ask({ question: 'Discard the ticks in this count and start over?', yes: 'Start over' }))) return;
    localStorage.removeItem(forAccount(`count:${code}`));
    location.reload();
  };
  if (resume) {
    const continueCounting = () => {
      keep(ticks);
      setResume(undefined);
    };
    return (
      <main>
        <h1>Count <Names text={fullName(place)} /></h1>
        <p>{progress.seen.length} ticked, {Object.keys(resume.reviewed).length - progress.seen.length} not seen.</p>
        <Problem text={error} />
        {!error && <Notice tone="warn">Save again to check whether your count went through.</Notice>}
        <button type="button" class="mt-4" disabled={busy} onClick={restart}>Start over</button>
        <div class="buttons sticky">
          <button type="button" disabled={busy} onClick={continueCounting}>Keep counting</button>
          <SaveCount disabled={busy} submit={() => submit(resume)} />
        </div>
      </main>
    );
  }
  if (holderProblem(place)) {
    return (
      <main>
        <p class="eyebrow">Counting</p>
        <h1>
          <Name of={place} />
        </h1>
        <HolderNotice holder={place} onAllowed={reload} onLevel={(level) => navigate(`/count/${level.code}`)} />
      </main>
    );
  }

  const seen = new Set(progress.seen);
  const inside = new Set(data.contents.map((thing) => thing.id));
  const extras = progress.extras.filter((thing) => seen.has(thing.id) && !inside.has(thing.id));
  const everything = [...data.contents, ...extras];
  const listed = everything.filter((thing) => isExpectedIn(thing, place.id) || seen.has(thing.id));
  const others = data.contents.filter((thing) => !thing.loan && !listed.includes(thing) && thing.portable);

  const update = (id: string, checked: boolean, extra?: Thing) => {
    const current = latest.current;
    const ids = new Set(current.seen);
    if (checked) ids.add(id);
    else ids.delete(id);
    const extras = current.extras.filter((thing) => thing.id !== id && ids.has(thing.id) && (thing.hideWhenEmpty || !inside.has(thing.id)));
    if (extra) extras.push(extra);
    keep({ startedAt: current.startedAt || data.now, seen: [...ids], extras });
  };
  const toggle = (thing: Thing, checked: boolean) => {
    setMessage(undefined);
    update(thing.id, checked, checked && thing.hideWhenEmpty ? thing : undefined);
  };
  const add = (thing: Thing) => {
    setMessage(`Ticked ${tagged(thing)}.`);
    update(thing.id, true, inside.has(thing.id) && !thing.hideWhenEmpty ? undefined : thing);
  };
  /** It was used up according to what is recorded, and here it is. */
  const putBack = (thing: Thing) =>
    run(async () => {
      setAgain(true);
      const back = await stowAgain(thing, { into: place });
      setAgain(false);
      if (!back || back === 'new') return;
      add(back);
      await reload();
    });
  const problemOf = (thing: Thing) => {
    if (thing.hidden) return { text: 'This empty bin is hidden.', open: thing.code };
    if (seen.has(thing.id)) return { text: 'Already ticked.' };
    if (isUsedUp(thing)) return null;
    return !thing.loan && thing.parent === place.id ? null : (sourceProblem(thing) ?? moveRefusal(thing) ?? destinationProblem(thing, place));
  };
  const create = (name: string) =>
    run(async () => {
      const created = await save((key) => api.create({ name, parent: place.id }, key));
      update(created.id, true);
      setMessage(`Added ${tagged(created)}.`);
      await reload();
    });

  if (toRecheck) {
    const changes = difference(everything, seen, place.id, startedAt);
    const { confirmed, found, missed } = changes;
    const incomplete = confirmed.length + found.length !== seen.size;
    const saveCount = () => submit(progress.pending ?? { requestId: crypto.randomUUID(), reviewed: reviewedCount(changes) });
    return (
      <main>
        <p class="eyebrow">
          Counting <Names text={fullName(place)} />
        </p>
        <StepTitle>Check the difference</StepTitle>
        <p>
          <b>{confirmed.length}</b> confirmed here.
        </p>
        {found.length > 0 && (
          <Section title={`Will be moved here (${found.length})`}>
            <ul class={list}>
              {found.map((thing) => (
                <li key={thing.id}>
                  <b>{placedName(thing)}</b>
                  <Marks thing={thing} />
                  <span>Recorded in:</span>
                  <Whereabouts thing={thing} />
                </li>
              ))}
            </ul>
          </Section>
        )}
        {toRecheck.length > 0 && (
          <Section title={missed.length === toRecheck.length ? `Not seen (${missed.length})` : `Rechecked · ${missed.length} not seen`}>
            <ul class="changes ticks wrap-anywhere">
              {toRecheck.map((thing) => (
                <li key={thing.id}>
                  <label>
                    <input type="checkbox" disabled={busy} checked={seen.has(thing.id)} onChange={(event) => toggle(thing, event.currentTarget.checked)} />
                    <span>
                      <b>{placedName(thing)}</b>
                      <span class="row-meta"><Numbers thing={thing} /></span>
                      {seen.has(thing.id) ? 'Confirmed here' : nextSighting(thing.sighting) === 'lost'
                        ? 'Missed twice, will be marked lost'
                        : 'Will be marked unverified'}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </Section>
        )}
        {!incomplete && !error && found.length === 0 && missed.length === 0 && <Notice tone="good">Everything is where it should be.</Notice>}
        <Problem reveal text={incomplete ? 'A ticked thing is no longer listed here. Start over to check the count.' : error} />
        {(incomplete || error) && <button type="button" class="mt-4" disabled={busy} onClick={restart}>Start over</button>}
        <div class="buttons sticky">
          <button type="button" disabled={busy} onClick={() => setToRecheck(undefined)}>
            Keep counting
          </button>
          <SaveCount disabled={busy || incomplete} submit={saveCount} />
        </div>
      </main>
    );
  }

  return (
    <main>
      <p class="eyebrow">Counting</p>
      <h1>{nameWithShelf(place)}</h1>
      <p class="title-line">
        <Tag code={place.code} />
        <small>{waited(place)}</small>
        <DateHint place={place} />
      </p>
      {place.split ? <SlotLinks contents={data.contents} action="count" /> : <p>Tick or scan what is really in here. Check a bin by its label, without opening it.</p>}
      {isFrame(place) && <SlotLinks contents={data.contents} action="count" />}

      {listed.length > 0 && (
        <ul class="ticks">
          {listed.map((thing) => (
            <li key={thing.id}>
              <label>
                <input type="checkbox" checked={seen.has(thing.id)} onChange={(event) => toggle(thing, event.currentTarget.checked)} />
                <span class="row-main">
                  <span class="row-title">
                    <ThingIcon thing={thing} />
                    <Spot of={thing} />
                    {placedName(thing)}
                  </span>
                  {thing.parent !== place.id && <Whereabouts thing={thing} />}
                  <span class="row-meta">
                    <Numbers thing={thing} />
                    <Badges thing={thing} />
                  </span>
                </span>
              </label>
              <DateHint place={thing} />
            </li>
          ))}
        </ul>
      )}
      {listed.length === 0 && <p class="empty">{place.split ? 'Nothing is loose in this bin.' : 'Nothing is recorded in here.'}</p>}

      <ThingPicker
        clearable
        camera
        shortcut={openCamera}
        scanFlow={{ busy, stop: error, onReading: setReading }}
        label="Code or name of what is here"
        check={problemOf}
        prefer={(thing) => thing.parent === place.id && !isUsedUp(thing) && !seen.has(thing.id)}
        paused={isAgain}
        onPick={(thing) => (isUsedUp(thing) ? putBack(thing) : add(thing))}
        additions={(text) => !mayWrite() ? [] : [{ label: `Add “${text}” as new`, run: () => create(text) }]}
      />
      <Problem text={error} />
      {message && !error && (
        <Notice tone="good">
          <Names text={message} />
        </Notice>
      )}
      {others.length > 0 && (
        <details>
          <summary>In use, lost or not expected ({others.length})</summary>
          <ThingList things={others} showPath={false} showNumbers onChoose={add} />
        </details>
      )}
      <div class="buttons sticky">
        <button
          type="button"
          class="primary wide"
          disabled={busy || reading}
          onClick={() => setToRecheck(difference(everything, seen, place.id, startedAt).missed)}
        >
          Compare ({progress.seen.length} ticked)
        </button>
        <button type="button" class="count-camera min-w-touch flex-none" aria-label="Open camera" title="Open camera" onClick={() => openCamera.current?.()}>
          <Icon name="scan" />
        </button>
      </div>
    </main>
  );
}

const list = 'changes wrap-anywhere [&>li]:border-b [&>li]:border-line [&>li]:pt-2 [&>li]:pb-3 [&>li>b]:block [&>li>span]:block';

function Finished({ place, result, listed }: { place: Thing; result: CountResult; listed: Thing[] }) {
  const { data } = useServer(queries.home);
  const next = data && countQueue(data.places).find((other) => other.id !== place.id);
  return (
    <main>
      <StepTitle>
        <Names text={`${fullName(place)} is counted`} />
      </StepTitle>
      <Notice tone="good">
        {result.confirmed} confirmed, {result.found.length} moved here, {result.missed.length} not seen.
      </Notice>
      {result.missed.length > 0 && (
        <ul class={list}>
          {result.missed.map(({ id, code, name, sighting }) => {
            const thing = listed.find((thing) => thing.id === id);
            return (
              <li key={id}>
                <a href={`/${code}`}>{thing ? placedName(thing) : name}</a>
                <Marks thing={thing} />
                <span>Now {sighting}</span>
              </li>
            );
          })}
        </ul>
      )}
      <div class="buttons">
        <a class="button" href={`/${place.code}`}>
          Open <Names text={fullName(place)} />
        </a>
        {next && (
          <a class="button primary" href={`/count/${next.code}`}>
            Count <Names text={fullName(next)} /> next
          </a>
        )}
      </div>
      {next && next.path.length > 0 && <Path path={next.path} />}
    </main>
  );
}
