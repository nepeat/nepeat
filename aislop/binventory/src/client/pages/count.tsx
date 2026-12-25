import { useState } from 'preact/hooks';
import { countQueue, difference, isExpectedIn, nextSighting } from '../../shared/count.js';
import { destinationProblem, sourceProblem } from '../../shared/move.js';
import type { CountResult, Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { Finder } from '../finder.js';
import { ago, describeType } from '../format.js';
import { useAction, useLoad, useSaved } from '../hooks.js';
import { Icon } from '../icons.js';
import { ScanPanel } from '../scanner.js';
import { Badges, Notice, Path, Problem, Section, Tag, ThingList, useTitle, Whereabouts } from '../ui.js';

const waited = (place: Thing) => (place.lastCountedAt ? `Counted ${ago(place.lastCountedAt)}` : 'Never counted');

export function CountQueuePage() {
  useTitle('Count');
  const { data, error } = useLoad(api.overview, []);
  const [next, ...rest] = data ? countQueue(data.places) : [];
  return (
    <main>
      <h1>Count a bin</h1>
      <Problem text={error} />
      {next && (
        <div class="suggestion">
          <p class="eyebrow">Waited longest</p>
          <h2>{next.name}</h2>
          <Whereabouts thing={next} />
          <p>{waited(next)}</p>
          <a class="button primary wide" href={`/count/${next.code}`}>
            Count {next.name}
          </a>
        </div>
      )}
      {rest.length > 0 && (
        <Section title="Then">
          <ul class="rows">
            {rest.map((place) => (
              <li key={place.code}>
                <a class="row" href={`/count/${place.code}`}>
                  <Icon name={place.type} label={describeType(place)} />
                  <span class="row-main">
                    <span class="row-title">{place.name}</span>
                    <Whereabouts thing={place} />
                    <span class="row-meta">
                      <Tag code={place.code} />
                      <Badges thing={place} />
                      <small>{waited(place)}</small>
                    </span>
                  </span>
                  <Icon name="chevron" />
                </a>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {data && !next && <p class="empty">Nothing to count yet. Stow something first.</p>}
    </main>
  );
}

interface Progress {
  startedAt: number;
  seen: string[];
  extras: Thing[];
}
const NOTHING: Progress = { startedAt: 0, seen: [], extras: [] };

export function CountPage({ code }: { code: string }) {
  const { data, error: loadError, reload } = useLoad(() => api.detail(code), [code]);
  const [progress, saveProgress] = useSaved<Progress>(`count:${code}`, NOTHING);
  const [scanning, setScanning] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [message, setMessage] = useState<string>();
  const [result, setResult] = useState<CountResult>();
  const { busy, error, run } = useAction();
  const place = data?.thing;
  useTitle(place ? `Count ${place.name}` : 'Count');
  if (!data || !place) return <main>{loadError && <Problem text={loadError} />}</main>;
  if (result) return <Finished place={place} result={result} />;

  const startedAt = progress.startedAt || data.now;
  const seen = new Set(progress.seen);
  const inside = new Set(data.contents.map((thing) => thing.code));
  const extras = progress.extras.filter((thing) => !inside.has(thing.code));
  const everything = [...data.contents, ...extras];
  const listed = everything.filter((thing) => isExpectedIn(thing, code) || seen.has(thing.code));
  const others = data.contents.filter((thing) => !listed.includes(thing) && thing.portable);

  const update = (next: Partial<Progress>) => saveProgress({ ...progress, startedAt, ...next });
  const toggle = (thing: Thing) => {
    setMessage(undefined);
    update({ seen: seen.has(thing.code) ? progress.seen.filter((other) => other !== thing.code) : [...progress.seen, thing.code] });
  };
  const add = (thing: Thing) => {
    const isInside = thing.parent === code;
    const problem = isInside ? null : (sourceProblem(thing) ?? destinationProblem(thing, place));
    if (problem) throw new Error(problem.text);
    if (seen.has(thing.code)) return setMessage(`${thing.name} is already ticked.`);
    setMessage(`Ticked ${thing.name}.`);
    update({ seen: [...progress.seen, thing.code], extras: isInside ? extras : [...extras, thing] });
  };
  const scan = (scanned: string) =>
    run(async () => {
      setMessage(undefined);
      const matches = await api.scan(scanned);
      const match = matches.find((thing) => thing.parent === code && !seen.has(thing.code)) ?? matches[0];
      if (!match) throw new Error(`Nothing has the code ${scanned}. Add it by name below.`);
      add(match);
    });
  const create = (name: string) =>
    run(async () => {
      const created = await api.create({ name, parent: code });
      update({ seen: [...progress.seen, created.code] });
      setMessage(`Added ${name}.`);
      await reload();
    });
  const submit = () =>
    run(async () => {
      setResult(await api.count(code, { startedAt, seen: progress.seen }));
      localStorage.removeItem(`count:${code}`);
      scrollTo(0, 0);
    });

  if (reviewing) {
    const { confirmed, found, missed } = difference(everything, seen, code, startedAt);
    return (
      <main>
        <p class="eyebrow">Counting {place.name}</p>
        <h1>Check the difference</h1>
        <p>
          <b>{confirmed.length}</b> confirmed here.
        </p>
        {found.length > 0 && (
          <Section title={`Will be moved here (${found.length})`}>
            <ul class="changes">
              {found.map((thing) => (
                <li key={thing.code}>
                  <b>{thing.name}</b>
                  <span>Recorded in:</span>
                  <Whereabouts thing={thing} />
                </li>
              ))}
            </ul>
          </Section>
        )}
        {missed.length > 0 && (
          <Section title={`Not seen (${missed.length})`}>
            <ul class="changes">
              {missed.map((thing) => (
                <li key={thing.code}>
                  <b>{thing.name}</b>
                  <span>
                    {nextSighting(thing.sighting) === 'lost'
                      ? 'Missed twice, will be marked lost'
                      : 'Will be marked unverified'}
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        )}
        {found.length === 0 && missed.length === 0 && <Notice tone="good">Everything is where it should be.</Notice>}
        <Problem text={error} />
        <div class="buttons sticky">
          <button type="button" onClick={() => setReviewing(false)}>
            Keep counting
          </button>
          <button type="button" class="primary" disabled={busy} onClick={submit}>
            Save count
          </button>
        </div>
      </main>
    );
  }

  return (
    <main>
      <p class="eyebrow">Counting</p>
      <h1>{place.name}</h1>
      <p class="title-line">
        <Tag code={code} />
        <small>{waited(place)}</small>
      </p>
      <p>Tick or scan what is really in here. Check a bin by its label, without opening it.</p>

      {listed.length > 0 && (
        <ul class="ticks">
          {listed.map((thing) => (
            <li key={thing.code}>
              <label>
                <input type="checkbox" checked={seen.has(thing.code)} onChange={() => toggle(thing)} />
                <span class="row-main">
                  <span class="row-title">
                    <Icon name={thing.type} label={describeType(thing)} />
                    {thing.name}
                  </span>
                  {thing.parent !== code && <Whereabouts thing={thing} />}
                  <span class="row-meta">
                    <Tag code={thing.code} />
                    <Badges thing={thing} />
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {listed.length === 0 && <p class="empty">Nothing is recorded in here.</p>}

      <button type="button" class="wide" aria-pressed={scanning} onClick={() => setScanning(!scanning)}>
        <Icon name="scan" />
        {scanning ? 'Stop scanning' : 'Scan labels'}
      </button>
      {scanning && <ScanPanel label="Or type a code" onCode={scan} />}
      <Problem text={error} />
      {message && !error && <Notice tone="good">{message}</Notice>}
      <Finder
        label="Something else in here? Type its name"
        exclude={(thing) => seen.has(thing.code)}
        onChoose={(thing) => run(async () => add(thing))}
        onCreate={create}
      />
      {others.length > 0 && (
        <details>
          <summary>In use, lost or not expected ({others.length})</summary>
          <ThingList things={others} showPath={false} onChoose={(thing) => run(async () => add(thing))} />
        </details>
      )}
      <div class="buttons sticky">
        <button type="button" class="primary wide" onClick={() => setReviewing(true)}>
          Compare ({progress.seen.length} ticked)
        </button>
      </div>
    </main>
  );
}

function Finished({ place, result }: { place: Thing; result: CountResult }) {
  const { data } = useLoad(api.overview, []);
  const next = data && countQueue(data.places).find((other) => other.code !== place.code);
  return (
    <main>
      <h1>{place.name} is counted</h1>
      <Notice tone="good">
        {result.confirmed} confirmed, {result.found.length} moved here, {result.missed.length} not seen.
      </Notice>
      {result.missed.length > 0 && (
        <ul class="changes">
          {result.missed.map((thing) => (
            <li key={thing.code}>
              <a href={`/${thing.code}`}>{thing.name}</a>
              <span>Now {thing.sighting}</span>
            </li>
          ))}
        </ul>
      )}
      <div class="buttons">
        <a class="button" href={`/${place.code}`}>
          Open {place.name}
        </a>
        {next && (
          <a class="button primary" href={`/count/${next.code}`}>
            Count {next.name} next
          </a>
        )}
      </div>
      {next && next.path.length > 0 && <Path path={next.path} />}
    </main>
  );
}
