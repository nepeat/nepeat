import { printAmount } from '../shared/amount.js';
import { isSame } from '../shared/codes.js';
import { compartmentsOf, dividersOf, type Compartment, type Grid } from '../shared/cases.js';
import { tagged, plainText } from '../shared/names.js';
import type { BinColor, Thing } from '../shared/types.js';
import './case.css';

const areaOf = ({ row, column, rows, columns }: Pick<Compartment, 'row' | 'column' | 'rows' | 'columns'>) =>
  ({ gridArea: `${row + 1} / ${column + 1} / span ${rows} / span ${columns}` });

const shapeOf = ({ columns }: Grid) => ({ '--columns': columns });

interface SketchProps {
  grid: Grid;
  binColor?: BinColor | null | undefined;
  /** The names of the compartments with something in them. */
  full?: readonly (string | undefined)[];
  marked?: string | undefined;
}

/** A small one, for seeing at a glance which compartment is meant. */
export const CaseSketch = ({ grid, binColor, full = [], marked }: SketchProps) => (
  <span class="case-sketch" data-bin-color={binColor} style={shapeOf(grid)} aria-hidden="true">
    {compartmentsOf(grid).map((part) => (
      <i key={part.name} class={part.name === marked ? 'cell-mark' : full.includes(part.name) ? 'cell-full' : undefined} style={areaOf(part)} />
    ))}
  </span>
);

/** There is only room for a number, or for what has to be bought soon. */
const stockOf = (thing: Thing) => printAmount(thing) || (thing.level === 'low' ? 'Low' : undefined);

interface DrawingProps {
  grid: Grid;
  binColor?: BinColor | null | undefined;
  things?: readonly Thing[];
  /** The code or ID of what to light up. */
  marked?: string | undefined;
  selected?: string | undefined;
  /** Leaves out where they lie already. */
  except?: string | undefined;
  choose?: (compartment: string) => void;
  /** Draws a handle on each divider. A tap takes it out or puts it back. */
  change?: (grid: Grid) => void;
}

/** A case from above, with the back at the top. */
export function CaseDrawing({ grid, binColor, things = [], marked, selected, except, choose, change }: DrawingProps) {
  return (
    <div class="case-scroll">
      <div class={`case ${change ? 'case-dividers' : ''}`} data-bin-color={binColor} style={shapeOf(grid)}>
        <div class="case-cells" role="group" aria-label="Compartments from above, front at the bottom">
          {compartmentsOf(grid).map((part) => {
            const { name } = part;
            const inside = things.filter(({ compartment }) => compartment === name);
            const found = inside.find(({ id }) => isSame(id, marked));
            const isMarked = found !== undefined;
            const first = found ?? inside[0];
            const look = `cell ${inside.length ? 'cell-full' : ''} ${isMarked ? 'cell-mark' : ''}`;
            const more = inside.length > 1 ? `+${inside.length - 1}` : first && stockOf(first);
            const text = (
              <>
                <span class="cell-head"><b>{name}</b>{more && <small>{more}</small>}</span>
                {first && <span class="cell-name" lang="en">{first.name}</span>}
              </>
            );
            if (!choose) return <div key={name} class={look} style={areaOf(part)}>{text}</div>;
            const label = `${name}: ${inside.length ? inside.map((thing) => [plainText(tagged(thing)), thing.estimate].filter(Boolean).join(', ')).join(', ') : 'empty'}`;
            return (
              <button
                key={name} type="button" class={look} style={areaOf(part)} title={label} aria-label={label}
                aria-current={isMarked ? 'location' : undefined} aria-pressed={selected === undefined ? undefined : selected === name}
                disabled={name === except} onClick={() => choose(name)}
              >
                {text}
              </button>
            );
          })}
          {change && dividersOf(grid).map(({ between: [first, second], isOut, isUpright, next, ...place }) => (
            <button
              key={`${first} ${second}`} type="button" style={areaOf(place)} onClick={() => change(next)}
              class={`divider ${isUpright ? 'divider-upright' : 'divider-flat'} ${isOut ? 'divider-out' : ''}`}
              aria-label={`Divider between ${first} and ${second}`} aria-pressed={!isOut}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
