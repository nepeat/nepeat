import { useRef, useState } from 'preact/hooks';
import { api } from './api.js';
import { useAction } from './hooks.js';
import { randomName } from './random-name.js';
import { Field, Problem } from './ui.js';

const SIDES = 6;
const CENTER = [12, 12] as const;
/** The pips around the center, in the order in which a die gets them. */
const AROUND = [[8, 8], [16, 16], [16, 8], [8, 16], [8, 12], [16, 12]] as const;

const pipsOf = (side: number) => [...AROUND.slice(0, side - (side % 2)), ...(side % 2 ? [CENTER] : [])];

const Die = ({ side }: { side: number }) => (
  <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3z" />
    <path class="pips" d={pipsOf(side).map(([x, y]) => `M${x} ${y}h.01`).join('')} />
  </svg>
);

interface NameFieldProps {
  value: string;
  /** What it will be called without a name. */
  unnamed: string;
  /** Gets a name in the same way whether it was typed or rolled. */
  onChange: (name: string) => void;
}

/** The field for a name, with a die that rolls a random one that nothing else has. */
export function NameField({ value, unnamed, onChange }: NameFieldProps) {
  const [{ rolls, side }, setDie] = useState({ rolls: 0, side: 5 });
  const [rolled, setRolled] = useState('');
  const { error, run } = useAction();
  const latest = useRef(value);
  latest.current = value;

  const roll = () =>
    run(async () => {
      // One of the five other sides, so that every roll can be seen.
      setDie({ rolls: rolls + 1, side: ((side + Math.floor(Math.random() * (SIDES - 1))) % SIDES) + 1 });
      const name = randomName([...(await api.names()), value]);
      // What was typed in the meantime stays.
      if (latest.current !== value) return;
      setRolled(name);
      onChange(name);
    });

  return (
    <>
      <div class="name-field">
        <Field label="Name">
          <input
            type="text"
            name="name"
            autocomplete="off"
            enterkeyhint="done"
            placeholder={unnamed}
            value={value}
            onInput={(event) => onChange(event.currentTarget.value)}
          />
        </Field>
        <button
          type="button"
          class={`die ${rolls > 0 ? 'die-rolled' : ''}`}
          title="Roll a random name"
          // The focus stays where it is, so the keyboard of a phone neither opens nor closes.
          onMouseDown={(event) => event.preventDefault()}
          onClick={roll}
        >
          <Die key={rolls} side={side} />
          <span class="unseen">Roll a random name</span>
        </button>
        <span class="unseen" role="status">
          {rolled === value && rolled}
        </span>
      </div>
      <Problem text={error} />
    </>
  );
}
