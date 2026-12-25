import { createContext, type ComponentChildren, type RefObject } from 'preact';
import { useContext, useEffect, useState } from 'preact/hooks';
import type { Problem as Refusal } from '../shared/move.js';
import type { HistoryEvent, PathNode, Thing } from '../shared/types.js';
import { ago, describeEvent, describeStock, describeThing, describeType, STATE_NAMES } from './format.js';
import { Icon } from './icons.js';

export const Tag = ({ code }: { code: string }) => (
  <span class={`tag ${code.startsWith('BIN') ? 'tag-bin' : 'tag-item'}`}>{code}</span>
);

export const Mobility = ({ portable }: { portable: boolean }) => (
  <span class="mobility">
    <Icon name={portable ? 'portable' : 'stationary'} />
    {portable ? 'Portable' : 'Stationary'}
  </span>
);

export const isPlace = (node: Pick<PathNode, 'type'>) => node.type === 'location' || node.type === 'bin';

const PathStep = ({ node }: { node: PathNode }) => (
  <>
    {isPlace(node) && <Icon name={node.portable ? 'portable' : 'stationary'} label={node.portable ? 'portable' : 'stationary'} />}
    {node.elevation && <b>{node.elevation} </b>}
    {node.name}
    {node.sighting !== 'seen' && <em> ({node.sighting})</em>}
  </>
);

export const Path = ({ path, links = false }: { path: PathNode[]; links?: boolean }) => (
  <ol class="path" aria-label="Where it is">
    {path.map((node) => (
      <li key={node.code}>{links ? <a href={`/${node.code}`}><PathStep node={node} /></a> : <PathStep node={node} />}</li>
    ))}
  </ol>
);

const noPlace = (thing: Thing) => {
  if (['sold', 'given_away', 'thrown_out'].includes(thing.state)) return STATE_NAMES[thing.state];
  return isPlace(thing) ? 'Top level' : 'No location recorded';
};

export const Whereabouts = ({ thing, links = false }: { thing: Thing; links?: boolean }) =>
  thing.path.length > 0 ? <Path path={thing.path} links={links} /> : <p class="path">{noPlace(thing)}</p>;

export function Badges({ thing, mobility = true }: { thing: Thing; mobility?: boolean }) {
  const stock = describeStock(thing);
  const short = thing.quantity === 0 || thing.level === 'low' || thing.level === 'out';
  return (
    <>
      {mobility && isPlace(thing) && <Mobility portable={thing.portable} />}
      {stock && <span class={`badge ${short ? 'badge-warn' : ''}`}>{stock}</span>}
      {thing.state !== 'stored' && <span class="badge">{STATE_NAMES[thing.state]}</span>}
      {thing.sighting !== 'seen' && (
        <span class={`badge ${thing.sighting === 'lost' ? 'badge-bad' : 'badge-warn'}`}>
          {thing.sighting === 'lost' ? 'Lost' : 'Unverified'}
        </span>
      )}
    </>
  );
}

interface RowProps {
  thing: Thing;
  showPath?: boolean;
  note?: string | undefined;
  problem?: Refusal | null;
  onChoose?: (thing: Thing) => void;
}

export function ThingRow({ thing, showPath = true, note, problem, onChoose }: RowProps) {
  const body = (
    <>
      <Icon name={thing.type} label={describeType(thing)} />
      <span class="row-main">
        <span class="row-title">
          {thing.elevation && <b class="elevation">{thing.elevation}</b>}
          {thing.name}
        </span>
        {showPath && <Whereabouts thing={thing} />}
        <span class="row-meta">
          <Tag code={thing.code} />
          {onChoose && <small>{describeType(thing)}</small>}
          <Badges thing={thing} mobility={!onChoose} />
          {note && <small>{note}</small>}
        </span>
        {problem && <span class="row-problem">{problem.text}</span>}
      </span>
      {!problem && <Icon name="chevron" />}
    </>
  );
  return (
    <li>
      {onChoose ? (
        <>
          <button
            type="button"
            class="row"
            aria-label={[describeThing(thing), note, problem && `Unavailable: ${problem.text}`].filter(Boolean).join('. ')}
            aria-disabled={problem ? 'true' : undefined}
            onClick={() => problem || onChoose(thing)}
          >
            {body}
          </button>
          {problem?.open && (
            <a class="row-open" href={`/${problem.open}/edit`}>
              Open {problem.open}
            </a>
          )}
        </>
      ) : (
        <a class="row" href={`/${thing.code}`}>
          {body}
        </a>
      )}
    </li>
  );
}

export const ThingList = ({ things, ...row }: { things: Thing[] } & Omit<RowProps, 'thing'>) => (
  <ul class="rows">
    {things.map((thing) => (
      <ThingRow key={thing.code} thing={thing} {...row} />
    ))}
  </ul>
);

export const Notice = ({ tone, children }: { tone: 'good' | 'warn' | 'bad'; children: ComponentChildren }) => (
  <div class={`notice notice-${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>
    {children}
  </div>
);

export const Problem = ({ text }: { text: string | undefined }) => (text ? <Notice tone="bad">{text}</Notice> : null);

export const Section = ({ title, action, children }: { title: string; action?: ComponentChildren; children: ComponentChildren }) => (
  <section>
    <header class="section-head">
      <h2>{title}</h2>
      {action}
    </header>
    {children}
  </section>
);

export const Field = ({ label, hint, children }: { label: string; hint?: string; children: ComponentChildren }) => (
  <label class="field">
    <span>{label}</span>
    {children}
    {hint && <small>{hint}</small>}
  </label>
);

interface ChoiceProps<T extends string> {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}

export const Choice = <T extends string>({ label, value, options, onChange }: ChoiceProps<T>) => (
  <fieldset class="choice">
    <legend>{label}</legend>
    <div>
      {options.map(([option, text]) => (
        <label key={option}>
          <input type="radio" checked={option === value} onChange={() => onChange(option)} />
          <span>{text}</span>
        </label>
      ))}
    </div>
  </fieldset>
);

export function Stepper({ value, onChange, label }: { value: number; onChange: (value: number) => void; label: string }) {
  return (
    <div class="stepper">
      <button type="button" aria-label={`Less ${label}`} onClick={() => onChange(Math.max(1, value - 1))}>
        −
      </button>
      <input
        type="number"
        inputMode="numeric"
        min={1}
        aria-label={label}
        value={value}
        onInput={(event) => onChange(Math.max(1, Math.round(Number(event.currentTarget.value)) || 1))}
      />
      <button type="button" aria-label={`More ${label}`} onClick={() => onChange(value + 1)}>
        +
      </button>
    </div>
  );
}

export const History = ({ events, about }: { events: HistoryEvent[]; about?: string }) => (
  <ol class="history">
    {events.map((event) => (
      <li key={event.id}>
        {event.thing.code !== about && <a href={`/${event.thing.code}`}>{event.thing.name}</a>}
        <span>{describeEvent(event)}</span>
        <small title={new Date(event.at).toLocaleString()}>
          {ago(event.at)} by {event.actor}
        </small>
      </li>
    ))}
  </ol>
);

interface Entry {
  field: RefObject<HTMLInputElement | null>;
  text: string;
  onText: (text: string) => void;
  onEnter: (text: string) => void;
}

export const PickerEntry = createContext<Entry | null>(null);

export function CodeEntry({ label, onCode }: { label: string; onCode: (code: string) => void }) {
  const picker = useContext(PickerEntry);
  const [own, setOwn] = useState('');
  const text = picker ? picker.text : own;
  return (
    <form
      class="entry"
      onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim()) return;
        if (picker) return picker.onEnter(text.trim());
        onCode(text.trim());
        setOwn('');
      }}
    >
      <input
        ref={picker?.field}
        type="text"
        aria-label={label}
        placeholder={label}
        value={text}
        autocomplete="off"
        spellcheck={false}
        enterkeyhint="search"
        onInput={(event) => (picker?.onText ?? setOwn)(event.currentTarget.value)}
      />
      <button type="submit">Find</button>
    </form>
  );
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · binventory`;
  }, [title]);
}
