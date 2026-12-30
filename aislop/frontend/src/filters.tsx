import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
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

/** One thing to filter by, with how many there are of each. Those that are chosen are always there. */
export function Choices({ title, choices, toggle }: { title?: string; choices: Choice[]; toggle: (value: string) => void }) {
  const [room, setRoom] = useState(FEW);
  if (!choices.length) return null;
  const shown = choices.filter((choice, i) => i < room || choice.checked);
  const left = choices.length - shown.length;
  return <fieldset class="filter-group">
    {title && <legend>{title}</legend>}
    {shown.map(({ value, name, shown, count, checked }) =>
      <button key={value} type="button" class="filter-choice" role="checkbox" aria-checked={checked}
        aria-label={`${name}, ${count.toLocaleString('en-US')}`} onClick={() => toggle(value)}>
        <span class="filter-box">{checked && <Glyph path={paths.check} />}</span>
        <span class="filter-name">{shown ?? name}</span>
        <small>{count.toLocaleString('en-US')}</small>
      </button>)}
    {left > 0 && <button type="button" class="filter-more" onClick={() => setRoom(room + MORE)}>{left.toLocaleString('en-US')} more</button>}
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
