import { useState } from 'preact/hooks';
import { destinationProblem, sourceProblem } from '../../shared/move.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { Finder, PlacePicker } from '../finder.js';
import { useAction, useLoad } from '../hooks.js';
import { Icon } from '../icons.js';
import { navigate } from '../router.js';
import { ScanPanel } from '../scanner.js';
import { Choice, Field, isPlace, Notice, Problem, Tag, ThingList, useTitle, Whereabouts } from '../ui.js';

export function StowStartPage() {
  useTitle('Stow');
  const { error, run } = useAction();
  const start = (code: string) =>
    run(async () => {
      const [match] = await api.scan(code);
      if (!match) throw new Error(`Nothing has the code ${code}. Scan again.`);
      if (match.type === 'consumable') throw new Error(`${match.name} is a consumable and cannot hold anything.`);
      navigate(`/stow/${match.code}`);
    });
  return (
    <main>
      <h1>Stow into which bin?</h1>
      <ScanPanel label="Or type the bin code" onCode={start} />
      <Problem text={error} />
      <PlacePicker onChoose={(place) => navigate(`/stow/${place.code}`)} />
    </main>
  );
}

type NewType = 'asset' | 'consumable';

export function StowPage({ code }: { code: string }) {
  const { data, error: loadError } = useLoad(() => api.detail(code), [code]);
  const [stowed, setStowed] = useState<Thing[]>([]);
  const [type, setType] = useState<NewType>('asset');
  const [scanning, setScanning] = useState(false);
  const [unknown, setUnknown] = useState<string>();
  const [asking, setAsking] = useState<Thing>();
  const [choices, setChoices] = useState<Thing[]>([]);
  const { error, run } = useAction();
  const place = data?.thing;
  useTitle(place ? `Stow into ${place.name}` : 'Stow');

  const finish = (thing: Thing) => {
    setStowed((list) => [thing, ...list.filter((other) => other.code !== thing.code)]);
    setUnknown(undefined);
    setAsking(undefined);
    setChoices([]);
  };
  const put = async (thing: Thing) => {
    if (!place) return;
    const problem = sourceProblem(thing) ?? destinationProblem(thing, place);
    if (problem) throw new Error(problem.text);
    finish(await api.move(thing.code, { to: code }));
  };
  const create = (name: string, scanned?: string) =>
    run(async () =>
      finish(
        await api.create({
          type,
          name,
          parent: code,
          ...(scanned && (type === 'asset' ? { serialNumber: scanned } : { barcode: scanned })),
        }),
      ),
    );
  const scan = (scanned: string) =>
    run(async () => {
      setUnknown(undefined);
      setAsking(undefined);
      setChoices([]);
      const matches = await api.scan(scanned);
      const [match] = matches;
      if (!match) return setUnknown(scanned);
      if (matches.length > 1) return setChoices(matches);
      if (match.code !== code && isPlace(match)) return setAsking(match);
      await put(match);
    });

  if (!place) return <main>{loadError && <Problem text={loadError} />}</main>;
  return (
    <main>
      <p class="eyebrow">Stowing into</p>
      <h1>
        <a href={`/${code}`}>{place.name}</a>
      </h1>
      <p class="title-line">
        <Tag code={code} />
        <a href="/stow">Change bin</a>
      </p>
      <Whereabouts thing={place} />

      <Choice
        label="New items are"
        value={type}
        options={[
          ['asset', 'Assets'],
          ['consumable', 'Consumables'],
        ]}
        onChange={setType}
      />
      <Finder
        label="Type what you are putting in"
        exclude={(thing) => sourceProblem(thing) !== null || destinationProblem(thing, place) !== null}
        onChoose={(thing) => run(() => put(thing))}
        onCreate={(name) => create(name)}
      />
      <button type="button" class="wide" aria-pressed={scanning} onClick={() => setScanning(!scanning)}>
        <Icon name="scan" />
        {scanning ? 'Stop scanning' : 'Scan items instead'}
      </button>
      {scanning && <ScanPanel label="Or type a code" onCode={scan} />}
      <Problem text={error} />

      {unknown && <NameUnknown key={unknown} code={unknown} type={type} onSave={(name) => create(name, unknown)} />}
      {choices.length > 0 && (
        <>
          <p>More than one thing has this code. Which one?</p>
          <ThingList things={choices} onChoose={(thing) => run(() => put(thing))} />
        </>
      )}
      {asking && (
        <Notice tone="warn">
          <p>
            You scanned <b>{asking.name}</b>.
          </p>
          <div class="buttons">
            <a class="button" href={`/stow/${asking.code}`}>
              Stow into it
            </a>
            {asking.portable && (
              <button type="button" onClick={() => run(() => put(asking))}>
                Put it in {place.name}
              </button>
            )}
          </div>
        </Notice>
      )}

      {stowed.length > 0 && (
        <>
          <h2>Stowed just now ({stowed.length})</h2>
          <ThingList things={stowed} showPath={false} />
        </>
      )}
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
        if (name.trim()) onSave(name.trim());
      }}
    >
      <p>
        <b>{code}</b> is new. It will be saved as the {type === 'asset' ? 'serial number' : 'barcode'}.
      </p>
      <Field label="What is it?">
        <input
          type="text"
          value={name}
          autocomplete="off"
          enterkeyhint="done"
          onInput={(event) => setName(event.currentTarget.value)}
        />
      </Field>
      <button type="submit" disabled={!name.trim()}>
        Add it here
      </button>
    </form>
  );
}
