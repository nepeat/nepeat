import { useState } from 'preact/hooks';
import { isSame } from '../shared/codes.js';
import { plainText, tagged } from '../shared/names.js';
import { slotsOf, type Split } from '../shared/slots.js';
import type { BinColor, Thing } from '../shared/types.js';
import { DateHint, DrawingHint } from './date-hint.js';
import { describeCount } from './format.js';
import { Choice, Name, ThingList, type DenseRows } from './ui.js';
import './slots.css';

export const SplitSketch = ({ split: { axis, cuts, steps } }: { split: Split }) => (
  <svg class="split-sketch" viewBox="-1 -1 38 26" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
    <rect width="36" height="24" rx="3" />
    {cuts.map((cut) => (
      <path key={cut} d={axis === 'across' ? `M${cut * 6} 0v24` : `M0 ${24 - (cut * 24) / (steps ?? 6)}h36`} />
    ))}
  </svg>
);

const SIZES: [string, number[]][] = [
  ['Halves', [3]],
  ['Thirds', [2, 4]],
  ['⅓ + ⅔', [2]],
  ['⅔ + ⅓', [4]],
  ['⅓ + ⅙ + ½', [2, 3]],
  ['½ + ⅙ + ⅓', [3, 4]],
  ['Four slots', [2, 3, 4]],
];
const DIVIDERS = [1, 2, 3, 4, 5, 6];

interface SplitPickerProps {
  value: Split | null;
  color?: BinColor | null | undefined;
  onChange: (next: Split | null) => void;
}

function SlotSizes({ value, onChange }: { value: Split; onChange: (next: Split) => void }) {
  const [more, setMore] = useState(false);
  const { axis, cuts, steps } = value;
  const options: [string, Split][] = SIZES.map(([name, cuts]) => [name, { axis, cuts }]);
  if (axis === 'deep') options.push(['Sevenths', { axis, steps: 7, cuts: steps === 7 ? cuts : DIVIDERS }]);
  const selected = options.findIndex(([, next]) => next.steps === steps && next.cuts.join() === cuts.join());
  const shown = more || selected >= 4 ? options : options.slice(0, 4);
  return (
    <div class="split-sizes">
      <Choice
        label={axis === 'deep' ? 'Slot sizes, front at the bottom' : 'Slot sizes'}
        value={String(selected)}
        options={shown.map(([name, split], index) => [
          String(index),
          <>
            <SplitSketch split={split} />
            {name}
          </>,
        ] as const)}
        onChange={(index) => onChange(options[Number(index)]![1])}
      />
      {selected < 4 && (
        <button type="button" class="link" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? 'Fewer sizes' : 'More sizes'}
        </button>
      )}
      {steps === 7 && (
        <fieldset class="choice split-dividers">
          <legend>Divider positions from the front</legend>
          <div>
            {DIVIDERS.map((cut) => {
              const checked = cuts.includes(cut);
              return (
                <label key={cut}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={checked && cuts.length === 1}
                    onChange={() => onChange({ ...value, cuts: DIVIDERS.filter((each) => (each === cut ? !checked : cuts.includes(each))) })}
                  />
                  <span>{cut}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
    </div>
  );
}

export function SplitPicker({ value, color, onChange }: SplitPickerProps) {
  return (
    <div class="split-picker" data-bin-color={color}>
      <Choice
        label="How is it split?"
        value={value?.axis ?? 'none'}
        options={[['none', 'No split'], ['across', 'Left to right'], ['deep', 'Front to back']]}
        onChange={(axis) => onChange(axis === 'none' ? null : { axis, cuts: value && !value.steps ? value.cuts : [3] })}
      />
      {value && <SlotSizes value={value} onChange={onChange} />}
    </div>
  );
}

interface BinDrawingProps {
  bin: Thing;
  contents: Thing[];
  inside: Thing[];
  marked?: string;
  dense?: DenseRows;
}

export function BinDrawing({ bin, contents, inside, marked, dense }: BinDrawingProps) {
  if (!bin.split) return null;
  const deep = bin.split.axis === 'deep';
  const slots = slotsOf(bin.split);
  if (deep) slots.reverse();
  const tracks = slots.map(({ span }) => `minmax(0, ${span}fr)`).join(' ');
  return (
    <>
      <div
        class={`bin-plan bin-${bin.split.axis} ${bin.portable ? 'bin-tote' : ''}`}
        data-bin-color={bin.binColor}
        style={deep ? { gridTemplateRows: tracks } : { gridTemplateColumns: tracks }}
        role="group"
        aria-label={`${bin.name} from above, front at the bottom`}
      >
        {slots.map(({ position, span }) => {
          const slot = contents.find((each) => each.slot === position);
          if (!slot) return <span key={position} />;
          const things = inside.filter(({ parent }) => parent === slot.id);
          const match = things.find(({ id }) => isSame(id, marked));
          const first = match ?? things[0];
          const name = plainText(tagged(slot));
          const label = [slot.name !== position && position, name, describeCount(things.length), first && plainText(tagged(first))]
            .filter(Boolean)
            .join(', ');
          return (
            <DrawingHint key={slot.id} place={slot}>
              <a
                class={`bin-slot ${span === 1 ? 'slot-thin' : ''}`}
                href={`/${slot.code}?in=${bin.code}`}
                aria-current={match || isSame(slot.id, marked) ? 'location' : undefined}
                aria-label={label}
                title={label}
              >
                <b class="slot-name">
                  <Name of={slot} />
                </b>
                {first ? (
                  <span class="slot-stock" data-bin-color={first.binColor}>
                    <Name of={first} />
                    {things.length > 1 && <b>+{things.length - 1}</b>}
                  </span>
                ) : (
                  <span class="slot-empty">Empty</span>
                )}
              </a>
            </DrawingHint>
          );
        })}
      </div>
      {contents.filter((thing) => thing.slot && thing.contentCount).map((slot) => (
        <section class="slot-contents" key={slot.id}>
          <h2>
            <a href={`/${slot.code}?in=${bin.code}`}><Name of={slot} /></a>
            <DateHint place={slot} />
          </h2>
          <ThingList
            things={inside.filter((thing) => thing.parent === slot.id)}
            showPath={false}
            canTake
            dense={dense}
            open={(thing) => `/${thing.code}?in=${bin.code}`}
          />
        </section>
      ))}
    </>
  );
}
