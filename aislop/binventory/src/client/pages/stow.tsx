import { useState } from 'preact/hooks';
import { destinationProblem, holderProblem, sourceProblem } from '../../shared/move.js';
import { defaultName, fullName } from '../../shared/names.js';
import type { Thing } from '../../shared/types.js';
import { forAccount } from '../account-storage.js';
import { api } from '../api.js';
import { HolderNotice, ThingPicker } from '../finder.js';
import { labelNumbers } from '../format.js';
import { useAction, useDraft, useLive, useRepeatedSave } from '../hooks.js';
import { AddedLabels } from '../printing/jobs.js';
import { navigate } from '../router.js';
import { Choice, Field, isPlace, Name, Names, Notice, PendingPage, Problem, SlotLinks, ThingList, ThingRow, useTitle, Whereabouts } from '../ui.js';
import { AddDialog } from './edit.js';

const lastStow = forAccount('last-stow');

export function StowStartPage() {
  useTitle('Stow');
  const [added, setAdded] = useDraft<Thing[]>('added things', []);
  const [isAdding, setAdding] = useDraft('adding', false);
  return (
    <main>
      <header class="section-head">
        <h1>Stow into which bin?</h1>
        <button type="button" onClick={() => setAdding(true)}>
          New item
        </button>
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
        lastStow={sessionStorage.getItem(lastStow)}
        paused={isAdding}
        label="Code or name of the bin"
        check={holderProblem}
        onPick={(place) => navigate(`/stow/${place.code}`)}
      />
      {isAdding && (
        <AddDialog
          into={null}
          offer="asset"
          onAdded={(things) => setAdded((before) => [...things, ...before])}
          onClose={() => setAdding(false)}
        />
      )}
    </main>
  );
}

type NewType = 'asset' | 'consumable';
const CODE_NAMES: Record<NewType, string> = { asset: 'serial number', consumable: 'barcode' };

export function StowPage({ code }: { code: string }) {
  const { data, error: loadError } = useLive(() => api.detail(code), [code]);
  const [stowed, setStowed] = useDraft<Thing[]>('stowed things', []);
  const [type, setType] = useDraft<NewType>('new items', 'asset');
  const [isAdding, setAdding] = useDraft('adding', false);
  const [unknown, setUnknown] = useState<string>();
  const [asking, setAsking] = useState<Thing>();
  const { error, run } = useAction();
  const add = useRepeatedSave('quick add');
  const place = data?.thing;
  useTitle(place ? `Stow into ${fullName(place)}` : 'Stow');

  const finish = (...things: Thing[]) => {
    if (place && things.some((thing) => thing.parent === place.id)) sessionStorage.setItem(lastStow, place.id);
    const ids = things.map((thing) => thing.id);
    setStowed((list) => [...things, ...list.filter((other) => !ids.includes(other.id))]);
    setUnknown(undefined);
    setAsking(undefined);
  };
  if (!place) return <PendingPage error={loadError} />;

  const put = async (thing: Thing) => finish(await api.move(thing.id, { from: thing.parent, fromState: thing.state, to: place.id }));
  const create = (name: string, scanned?: string) =>
    run(async () =>
      finish(
        await add((key) => api.create({
          type,
          name,
          parent: place.id,
          ...(scanned && (type === 'asset' ? { serialNumber: scanned } : { barcode: scanned })),
        }, key)),
      ),
    );
  const problemOf = (thing: Thing) => sourceProblem(thing) ?? destinationProblem(thing, place);
  const askName = (scanned: string) => {
    setAsking(undefined);
    setUnknown(scanned);
  };
  const isOtherPlace = (thing: Thing) => !thing.loan && isPlace(thing) && thing.id !== place.id;
  const pick = (thing: Thing, how: 'code' | 'list') =>
    run(async () => {
      setUnknown(undefined);
      setAsking(undefined);
      if (isOtherPlace(thing) && (how === 'code' || problemOf(thing))) return setAsking(thing);
      await put(thing);
    });
  return (
    <main>
      <p class="eyebrow">Stowing into</p>
      <h1>
        <a href={`/${place.code}`}>
          <Name of={place} />
        </a>
      </h1>
      <p class="title-line">
        <a href="/stow">Change bin</a>
      </p>
      <Whereabouts thing={place} />
      {data && place.split && <SlotLinks contents={data.contents} action="stow" />}
      <HolderNotice holder={place} onLevel={(level) => navigate(`/stow/${level.code}`)} />

      {!holderProblem(place) && (
        <>
          <div class="beside">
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
          </div>
          <ThingPicker
            camera
            clearable
            paused={isAdding}
            label="What are you putting in?"
            check={(thing) => (isOtherPlace(thing) ? null : problemOf(thing))}
            onPick={pick}
            onUnknownScan={askName}
            additions={(text, hasMatches) => [
              { label: `Add “${text}” as new`, run: () => create(text) },
              ...(hasMatches
                ? []
                : [{ label: `Add something with the ${CODE_NAMES[type]} ${text}`, run: () => askName(text) }]),
            ]}
          />
        </>
      )}
      <Problem text={error} />
      <AddedLabels />

      {unknown && <NameUnknown key={unknown} code={unknown} type={type} onSave={(name) => create(name, unknown)} />}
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
            {stowed.map((thing) => <ThingRow key={thing.id} thing={thing} showPath={false} numbers={labelNumbers(thing)} />)}
          </ul>
        </>
      )}
      {isAdding && <AddDialog into={place} offer={type} onAdded={(things) => finish(...things)} onClose={() => setAdding(false)} />}
    </main>
  );
}

interface NameUnknownProps {
  code: string;
  type: NewType;
  onSave: (name: string) => void;
}

function NameUnknown({ code, type, onSave }: NameUnknownProps) {
  const [name, setName] = useState('');
  return (
    <form
      class="notice notice-warn"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(name.trim());
      }}
    >
      <p>
        <b>{code}</b> is new. It will be saved as the {CODE_NAMES[type]}.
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
      <button type="submit">Add it here</button>
    </form>
  );
}
