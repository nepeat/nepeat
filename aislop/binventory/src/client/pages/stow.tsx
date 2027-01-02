import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { asin, clearAsin, pieceLabel } from '../../shared/amazon.js';
import { isProductCode } from '../../shared/label-rules.js';
import { destinationProblem, holderProblem, sourceProblem } from '../../shared/move.js';
import { defaultName, fullName } from '../../shared/names.js';
import { compartmentAt } from '../../shared/cases.js';
import { isFrame } from '../../shared/drawers.js';
import { isUsedUp, type Thing } from '../../shared/types.js';
import { CaseDrawing, CaseSketch } from '../case.js';
import { forAccount } from '../account-storage.js';
import { api } from '../api.js';
import { HolderNotice, ThingPicker } from '../finder.js';
import { labelNumbers } from '../format.js';
import { useAction, useDraft, useRepeatedSave } from '../hooks.js';
import { completeNote, NewNote, noteOf, type NoteDraft } from '../notes.js';
import { useReloadLoss } from '../reload.js';
import { queries, useServer } from '../server.js';
import { AddedLabels } from '../printing/jobs.js';
import { currentVisit, navigate } from '../router.js';
import type { WaitingScans } from '../scanning/delivery.js';
import { listenForScans } from '../scanning/keys.js';
import { stowAgain, usedUpTwin } from '../stow-again.js';
import { previousPlace } from '../used-up.js';
import { Choice, Field, isPlace, Name, Names, Notice, PendingPage, Problem, SlotLinks, ThingList, ThingRow, useTitle, Whereabouts } from '../ui.js';
import { AddDialog } from './edit.js';
import { ForWriters, moveRefusal, useMayWrite } from '../rights.js';

const lastStow = forAccount('last-stow');

export function StowPage({ code, compartment }: { code: string | null; compartment: string | null }) {
  const next = useRef<{ visit: number; code: string; waiting: WaitingScans } | null>(null);
  const start = (place: Thing, waiting: WaitingScans) => {
    navigate(`/stow/${place.code}`);
    next.current = { visit: currentVisit(), code: place.code, waiting };
  };
  if (!code) return <StowStartPage onPick={start} />;
  const pending = next.current;
  const waiting = pending?.code === code && pending.visit === currentVisit() ? pending.waiting : undefined;
  return <StowInto key={`${code} ${compartment}`} code={code} compartment={compartment} waiting={waiting} />;
}

function StowStartPage({ onPick }: { onPick: (place: Thing, waiting: WaitingScans) => void }) {
  useTitle('Stow');
  const waiting = useRef<WaitingScans>([]);
  const [added, setAdded] = useDraft<Thing[]>('added things', []);
  const [isAdding, setAdding] = useDraft('adding', false);
  return (
    <main>
      <header class="section-head">
        <h1>Stow into which bin?</h1>
        <ForWriters><button type="button" onClick={() => setAdding(true)}>
          New item
        </button></ForWriters>
      </header>
      <AddedLabels />
      {added.length > 0 && (
        <>
          <h2>Added just now ({added.length})</h2>
          <ThingList things={added} />
        </>
      )}
      <ThingPicker
        camera
        clearable
        places
        binsFirst
        lastStow={sessionStorage.getItem(lastStow)}
        paused={isAdding}
        label="Code or name of the bin"
        check={holderProblem}
        scanFlow={{ waiting: waiting.current, stopAtChoice: true }}
        onPick={(place) => onPick(place, waiting.current)}
      />
      {isAdding && (
        <AddDialog
          into={null}
          offer="asset"
          onAdded={(things) => setAdded((before) => [...things, ...before])}
          onUndone={({ id }) => setAdded((before) => before.filter((thing) => thing.id !== id))}
          onClose={() => setAdding(false)}
        />
      )}
    </main>
  );
}

type NewType = 'asset' | 'consumable';
const codeName = (type: NewType, code: string) =>
  pieceLabel(code) ? 'unit label' : clearAsin(code) ? 'ASIN' : type === 'consumable' || isProductCode(code) ? 'barcode' : 'serial number';

function newNumbers(type: NewType, name: string, code: string) {
  const label = pieceLabel(code);
  const product = label?.gtin ?? (isProductCode(code) ? asin(code) ?? code : null);
  if (type === 'consumable') return { barcode: code };
  if (!product && !label) return { serialNumber: code };
  return {
    ...(label && { identifiers: [label.identifier] }),
    ...(product && { product: { name: name || product, partNumbers: [product] } }),
  };
}

/** Where in a case everything goes that is stowed next. */
function StowSpot({ place, contents, compartment, choose }: { place: Thing; contents: Thing[]; compartment: string | undefined; choose: (compartment: string | null) => void }) {
  const [isChoosing, setChoosing] = useState(!compartment);
  if (!isChoosing) {
    return (
      <div class="stow-spot">
        <CaseSketch grid={place.grid!} binColor={place.binColor} full={contents.map((thing) => thing.compartment)} marked={compartment} />
        <b>{compartment ?? 'Loose in the case'}</b>
        <button type="button" onClick={() => setChoosing(true)}>Change</button>
      </div>
    );
  }
  const pick = (next: string | null) => {
    choose(next);
    setChoosing(false);
  };
  return (
    <div class="drawer-actions">
      <CaseDrawing grid={place.grid!} binColor={place.binColor} things={contents} selected={compartment ?? ''} choose={pick} />
      <button type="button" class="link" onClick={() => pick(null)}>Loose in the case</button>
    </div>
  );
}

type Stowed = Thing & { undo?: { from: string; key: string } };

function StowInto({ code, compartment: wanted, waiting }: { code: string; compartment: string | null; waiting: WaitingScans | undefined }) {
  const { data, error: loadError } = useServer(queries.thing(code));
  const [stowed, setStowed] = useDraft<Stowed[]>('stowed things', []);
  const [type, setType] = useDraft<NewType>('new items', wanted ? 'consumable' : 'asset');
  const [cell, setCell] = useDraft('compartment', wanted);
  const [isAdding, setAdding] = useDraft('adding', false);
  const [unknown, setUnknown] = useState<string>();
  const [note, setNote] = useDraft<NoteDraft | undefined>('quick note', undefined);
  const [asking, setAsking] = useState<Thing>();
  const [isAgain, setAgain] = useState(false);
  const { busy, error, run } = useAction();
  const add = useRepeatedSave('quick add');
  const writes = useMayWrite();
  const place = data?.thing;
  useTitle(place ? `Stow into ${fullName(place)}` : 'Stow');
  useLayoutEffect(() => {
    if (!waiting) return;
    if (loadError || isAdding || (place && holderProblem(place))) {
      waiting.length = 0;
      return;
    }
    if (!place) return listenForScans((codes) => waiting.push(...codes.map((code) => ({ code }))));
  }, [waiting, place, loadError, isAdding]);

  const finish = (...things: Stowed[]) => {
    if (place && things.some((thing) => thing.parent === place.id)) sessionStorage.setItem(lastStow, place.id);
    const ids = things.map((thing) => thing.id);
    setStowed((list) => [...things, ...list.filter((other) => !ids.includes(other.id))]);
    setUnknown(undefined);
    setAsking(undefined);
  };
  if (!place) return <PendingPage error={loadError && waiting ? `${loadError} Check the bin and scan again.` : loadError} />;

  const compartment = compartmentAt(place.grid, cell);
  const put = async (thing: Thing) => {
    const moved = await api.move(thing.id, {
      from: thing.parent, fromDrawer: thing.drawer ?? null, fromCompartment: thing.compartment ?? null,
      fromState: thing.state, to: place.id, ...(place.grid && { compartment: compartment ?? null }),
    });
    finish({ ...moved, undo: { from: previousPlace(thing), key: crypto.randomUUID() } });
  };
  const undo = (thing: Stowed) => run(async () => {
    const back = await api.undoMove(thing.id, { movedAt: thing.lastSeenAt }, thing.undo!.key);
    setStowed((list) => list.flatMap((item) => item.id !== thing.id ? item : back.parent === place.id ? back : []));
  });
  const putBack = async (thing: Thing, canAdd = false) => {
    setAgain(true);
    const answer = await stowAgain(thing, { into: place, canAdd, hasNewNote: !!note });
    setAgain(false);
    if (!answer || answer === 'new') return answer;
    if (compartment && answer.compartment !== compartment) await put(answer);
    else finish(answer);
    return answer;
  };
  const create = (name: string, scanned?: string) =>
    run(async () => {
      if (note && !completeNote(note)) throw new Error('Finish or clear the note first.');
      const twin = await usedUpTwin(name);
      const answer = twin ? await putBack(twin, true) : 'new';
      if (answer !== 'new') {
        if (answer && scanned && isProductCode(scanned) && !answer.barcode) finish(await api.update(answer.id, { barcode: scanned }));
        return;
      }
      finish(
        await add((key) => api.create({
          type,
          name,
          parent: place.id,
          ...(note && { notes: [noteOf(note)] }),
          ...(compartment && { compartment }),
          ...(scanned && newNumbers(type, name, scanned)),
        }, key)),
      );
    });
  const problemOf = (thing: Thing) => {
    const problem = sourceProblem(thing) ?? moveRefusal(thing) ?? destinationProblem(thing, place);
    return problem?.alreadyThere && place.grid && thing.compartment !== compartment ? null : problem;
  };
  const askName = (scanned: string) => {
    setAsking(undefined);
    setUnknown(scanned);
  };
  const isOtherPlace = (thing: Thing) => !thing.loan && isPlace(thing) && thing.id !== place.id;
  const pick = (thing: Thing, how: 'code' | 'list') =>
    run(async () => {
      setUnknown(undefined);
      setAsking(undefined);
      if (isUsedUp(thing)) return putBack(thing);
      if (isOtherPlace(thing) && (how === 'code' || problemOf(thing))) return setAsking(thing);
      await put(thing);
    });
  return (
    <main>
      <p class="eyebrow flex justify-between">Stowing into <a href="/stow">Change bin</a></p>
      <h1>
        <a href={`/${place.code}`}>
          <Name of={place} />
        </a>
      </h1>
      {data && (place.split || isFrame(place)) && <SlotLinks contents={data.contents} action="stow" />}
      {data && place.grid && !place.loan && <StowSpot place={place} contents={data.contents} compartment={compartment} choose={setCell} />}
      <HolderNotice holder={place} onLevel={(level) => navigate(`/stow/${level.code}`)} />

      {!holderProblem(place) && (
        <>
          <ThingPicker
            camera
            clearable
            paused={isAdding || isAgain}
            scanFlow={{ waiting, busy, stop: error || asking || unknown }}
            label="What are you putting in?"
            confirmPick={(thing) => {
              if (!thing.food || isUsedUp(thing)) return;
              const { quantity, name } = thing;
              return quantity !== null && quantity > 1 ? `Move all ${quantity} ${name} here?` : `Move ${name} here?`;
            }}
            check={(thing) => (isOtherPlace(thing) || isUsedUp(thing) ? null : problemOf(thing))}
            onPick={pick}
            {...(writes && { onUnknownScan: askName, additions: (text: string, hasMatches: boolean) => [
              { label: `Add “${text}” as new`, run: () => create(text) },
              ...(hasMatches
                ? []
                : [{ label: `Add something with the ${codeName(type, text)} ${text}`, run: () => askName(text) }]),
            ] })}
          />
          {writes && <div class="beside">
            <Choice
              label="New items are"
              value={type}
              options={[
                ['asset', 'Assets'],
                ['consumable', 'Consumables'],
              ]}
              onChange={setType}
            />
            <button type="button" onClick={() => setAdding(true)}>
              New item
            </button>
          </div>}
          {writes && !unknown && <NewNote key={stowed[0]?.id} label="Note for new entries" note={note} change={setNote} />}
        </>
      )}
      <Problem text={error} reveal />
      <AddedLabels />
      <Whereabouts thing={place} />

      {unknown && <NameUnknown key={unknown} code={unknown} type={type} note={note} setNote={setNote} onSave={(name) => create(name, unknown)} />}
      {asking && (
        <Notice tone="warn">
          <p>
            You chose{' '}
            <b>
              <Names text={fullName(asking)} />
            </b>
            .
          </p>
          <div class="buttons">
            <a class="button" href={`/stow/${asking.code}`}>
              Stow into it
            </a>
            {!problemOf(asking) && (
              <button type="button" onClick={() => run(() => put(asking))}>
                Put it in <Names text={fullName(place)} />
              </button>
            )}
          </div>
        </Notice>
      )}

      {stowed.length > 0 && (
        <>
          <h2>Stowed just now ({stowed.length})</h2>
          <ul class="rows">
            {stowed.map((thing) => (
              <ThingRow key={thing.id} thing={thing} showPath={false} numbers={labelNumbers(thing)}
                note={thing.undo && `Before: ${thing.undo.from}`}
                beside={thing.undo && <button type="button" class="mr-3" disabled={busy} onClick={() => undo(thing)}>Undo</button>} />
            ))}
          </ul>
        </>
      )}
      {isAdding && <AddDialog into={place} compartment={compartment} offer={type} firstNote={note} onAdded={(things) => finish(...things)} onUndone={({ id }) => setStowed((list) => list.filter((thing) => thing.id !== id))} onClose={() => setAdding(false)} />}
    </main>
  );
}

interface NameUnknownProps {
  code: string;
  type: NewType;
  note: NoteDraft | undefined;
  setNote: (note: NoteDraft | undefined) => void;
  onSave: (name: string) => void;
}

function NameUnknown({ code, type, note, setNote, onSave }: NameUnknownProps) {
  const [name, setName] = useState('');
  useReloadLoss(name ? 'the new code and name in Stow' : 'the new code in Stow');
  return (
    <form
      class="notice notice-warn"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(name.trim());
      }}
    >
      <p>
        <b>{code}</b> is new · {codeName(type, code)}
      </p>
      <Field label="What is it?">
        <input
          type="text"
          value={name}
          placeholder={defaultName({ type, product: null })}
          autocomplete="off"
          enterkeyhint="done"
          onInput={(event) => setName(event.currentTarget.value)}
        />
      </Field>
      <NewNote note={note} change={setNote} />
      <button type="submit" class="wide" disabled={!!note && !completeNote(note)}>Add it here</button>
    </form>
  );
}
