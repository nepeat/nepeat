import { compartmentsOf, DEFAULT_GRID, MAX_GRID_COLUMNS, MAX_GRID_ROWS, MAX_SLOTS, resizeGrid, type Grid, type Toolbox } from '../shared/cases.js';
import type { DrawerRow } from '../shared/drawers.js';
import { MAX_NAME } from '../shared/names.js';
import type { BinColor, Thing } from '../shared/types.js';
import { CaseDrawing, CaseSketch } from './case.js';
import { AmmoSketch } from './ammo.js';
import { Icon } from './icons.js';
import { DEFAULT_ROWS, DrawerSketch, RowPicker } from './drawers.js';
import { ToolboxSketch } from './toolbox.js';
import { Choice, Stepper } from './ui.js';

/** The places in a bin. It has one of the three. */
export interface BinLayout {
  organizer?: DrawerRow[];
  toolbox?: Toolbox;
  grid?: Grid;
}
export type LayoutKind = keyof BinLayout;

export const DEFAULT_LAYOUTS = { organizer: DEFAULT_ROWS, toolbox: { slots: 4 }, grid: DEFAULT_GRID };

export const layoutOf = ({ organizer, toolbox, grid }: Pick<Thing, LayoutKind>): BinLayout | undefined =>
  organizer ? { organizer } : toolbox ? { toolbox } : grid ? { grid } : undefined;

type Color = { binColor?: BinColor | null | undefined };

export const BinLooks = ({ value, binColor, change }: Color & { value: 'ammo' | null; change: (look: 'ammo' | null) => void }) => (
  <div class="bin-looks">
    <Choice
      label="Bin look"
      value={value ?? 'plain'}
      options={[
        ['plain', <><Icon name="bin" binColor={binColor ?? undefined} />Plain bin</>],
        ['ammo', <><AmmoSketch binColor={binColor} />Ammo case</>],
      ]}
      onChange={(look) => change(look === 'ammo' ? look : null)}
    />
  </div>
);

const upTo = (most: number) => Array.from({ length: most }, (_, index) => <option key={index}>{index + 1}</option>);

/** How many compartments a case has, and which dividers are in it. */
export function GridPicker({ grid, binColor, change }: Color & { grid: Grid; change: (grid: Grid) => void }) {
  const count = compartmentsOf(grid).length;
  return (
    <div class="grid-picker">
      <div class="grid-size">
        <label>
          Rows
          <select value={grid.rows} onChange={(event) => change(resizeGrid(grid, { ...grid, rows: Number(event.currentTarget.value) }))}>{upTo(MAX_GRID_ROWS)}</select>
        </label>
        <label>
          Across
          <select value={grid.columns} onChange={(event) => change(resizeGrid(grid, { ...grid, columns: Number(event.currentTarget.value) }))}>{upTo(MAX_GRID_COLUMNS)}</select>
        </label>
        <span><b>{count}</b> {count === 1 ? 'compartment' : 'compartments'}</span>
      </div>
      <CaseDrawing grid={grid} binColor={binColor} change={change} />
    </div>
  );
}

interface LayoutProps extends Color {
  layout: BinLayout;
  change: (layout: BinLayout) => void;
  /** Also offers the other kinds. */
  canTurn?: boolean;
}

export function LayoutPicker({ layout, binColor, change, canTurn = false }: LayoutProps) {
  const { organizer, toolbox, grid } = layout;
  const kind = organizer ? 'organizer' : toolbox ? 'toolbox' : 'grid';
  return (
    <>
      {canTurn && (
        <div class="layout-kinds">
          <Choice
            label="What kind?"
            value={kind as LayoutKind}
            options={[
              ['organizer', <><DrawerSketch rows={organizer ?? DEFAULT_ROWS} />Drawers</>],
              ['toolbox', <><ToolboxSketch toolbox={toolbox ?? DEFAULT_LAYOUTS.toolbox} binColor={binColor} />Toolbox</>],
              ['grid', <><CaseSketch grid={grid ?? DEFAULT_GRID} binColor={grid && binColor} />Case</>],
            ]}
            onChange={(next) => change({ [next]: DEFAULT_LAYOUTS[next] })}
          />
        </div>
      )}
      {organizer && <RowPicker rows={organizer} change={(organizer) => change({ organizer })} />}
      {toolbox && (
        <div class="field">
          <span>How many cases?</span>
          <Stepper label="cases" most={MAX_SLOTS} value={toolbox.slots} onChange={(slots) => change({ toolbox: { slots } })} />
        </div>
      )}
      {grid && <GridPicker grid={grid} binColor={binColor} change={(grid) => change({ grid })} />}
    </>
  );
}

interface NewCasesProps {
  slots: number;
  names: readonly string[];
  grid: Grid;
  change: (cases: { names?: string[]; grid?: Grid }) => void;
}

/** What the cases of a new toolbox are called, and the compartments that all of them have. */
export const NewCases = ({ slots, names, grid, change }: NewCasesProps) => (
  <>
    <fieldset class="case-names">
      <legend>Names of the cases</legend>
      {Array.from({ length: slots }, (_, index) => (
        <label key={index}>
          <b>{index + 1}</b>
          <input
            type="text" aria-label={`Name of case ${index + 1}`} value={names[index] ?? ''} maxLength={MAX_NAME} placeholder="Case" autocomplete="off"
            onInput={(event) => change({ names: Array.from({ length: slots }, (_, each) => (each === index ? event.currentTarget.value : names[each] ?? '')) })}
          />
        </label>
      ))}
    </fieldset>
    <fieldset class="case-names">
      <legend>In each case</legend>
      <GridPicker grid={grid} change={(grid) => change({ grid })} />
    </fieldset>
  </>
);
