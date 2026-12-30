import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { Glyph, paths } from './icons.js';

export interface Choice {
  value: string;
  /** What is read out. `shown` stands on the screen instead, when it is not only text. */
  name: string;
  shown?: ComponentChildren;
  count: number;
  checked: boolean;
}

const FEW = 8;
const MORE = 50;

/** What is typed here narrows the choices down. It never takes the focus by itself. */
export function FindChoice({ value, type, blur }: { value: string; type: (value: string) => void; blur?: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  return <div class="filter-find">
    <Glyph path={paths.find} />
    <input ref={input} type="text" aria-label="Find a filter" placeholder="Find a filter" value={value} enterKeyHint="done"
      autoComplete="off" autoCorrect="off" autoCapitalize="off" spellcheck={false}
      onInput={event => type(event.currentTarget.value)} onBlur={blur} onKeyDown={event => {
        if (event.isComposing) return;
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key !== 'Escape' || !value) return;
        event.preventDefault();
        event.stopPropagation();
        type('');
      }} />
    {value && <button type="button" aria-label="Clear text" onClick={() => {
      type('');
      input.current?.focus();
    }}><Glyph path={paths.close} /></button>}
  </div>;
}

/**
 * One thing to filter by, with how many there are of each. Those that are chosen are always there. `found`: the choices that
 * fit what was typed, which come first and can be ticked together.
 */
export function Choices({ title, choices, toggle, found, toggleAll }: {
  title?: string; choices: Choice[]; toggle: (value: string) => void;
  found?: Set<string>; toggleAll?: (values: string[], on: boolean) => void;
}) {
  const [more, setMore] = useState(0);
  if (!choices.length) return null;
  const room = (found ? MORE : FEW) + more;
  const ordered = found ? [...choices.filter(choice => found.has(choice.value)), ...choices.filter(choice => !found.has(choice.value))] : choices;
  const shown = ordered.filter((choice, i) => i < room || choice.checked);
  const left = choices.length - shown.length;
  const ticked = found ? choices.filter(choice => choice.checked && found.has(choice.value)).length : 0;
  const isAll = ticked === found?.size;
  return <fieldset class="filter-group">
    {title && <legend>{title}</legend>}
    {found && toggleAll && found.size > 1 && <button type="button" class="filter-choice" role="checkbox"
      aria-checked={isAll || (ticked > 0 && 'mixed')} aria-label={`All ${found.size.toLocaleString('en-US')} in ${title ?? 'filters'}`}
      onClick={() => toggleAll([...found], !isAll)}>
      <span class="filter-box">{ticked > 0 && <Glyph path={isAll ? paths.check : paths.some} />}</span>
      <span class="filter-name filter-all">All {found.size.toLocaleString('en-US')}</span>
    </button>}
    {shown.map(({ value, name, shown, count, checked }) =>
      <button key={value} type="button" class="filter-choice" role="checkbox" aria-checked={checked}
        aria-label={`${name}, ${count.toLocaleString('en-US')}`} onClick={() => toggle(value)}>
        <span class="filter-box">{checked && <Glyph path={paths.check} />}</span>
        <span class="filter-name">{shown ?? name}</span>
        <small>{count.toLocaleString('en-US')}</small>
      </button>)}
    {left > 0 && <button type="button" class="filter-more" onClick={() => setMore(more + MORE)}>{left.toLocaleString('en-US')} more</button>}
  </fieldset>;
}

export interface Chip {
  key: string;
  name: string;
  shown?: ComponentChildren;
  remove: () => void;
}

export function Chips({ chips, clear }: { chips: Chip[]; clear: () => void }) {
  if (!chips.length) return null;
  return <ul class="filter-chips" aria-label="Set filters">
    {chips.map(({ key, name, shown, remove }) => <li key={key}>
      <button type="button" class="filter-chip" aria-label={`Remove ${name}`} onClick={remove}>
        <span>{shown ?? name}</span><Glyph path={paths.close} />
      </button>
    </li>)}
    <li key="clear"><button type="button" class="filter-clear" onClick={clear}>Clear all</button></li>
  </ul>;
}

export function Segments<T extends string>({ label, value, options, choose }: {
  label: string;
  value: T;
  options: { value: T; name: string; path: string }[];
  choose: (value: T) => void;
}) {
  return <div class="segments" role="group" aria-label={label}>
    {options.map(({ value: own, name, path }) =>
      <button key={own} type="button" aria-label={name} title={name} aria-pressed={own === value} onClick={() => choose(own)}>
        <Glyph path={path} />
      </button>)}
  </div>;
}
