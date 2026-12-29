import { rowName } from './drawers.js';

/** The compartments of a case, seen from above. `joined` has those without a divider in them, such as "A1:B2". */
export interface Grid {
  rows: number;
  columns: number;
  joined?: string[];
}

/** A box with slots for cases, numbered from the top, and an open compartment above them. */
export interface Toolbox {
  slots: number;
}

export const MAX_SLOTS = 8;
export const MAX_GRID_ROWS = 10;
export const MAX_GRID_COLUMNS = 12;
export const DEFAULT_GRID: Grid = { rows: 3, columns: 6 };
/** What a case is called when nobody gave it a name. */
export const CASE = 'Case';

export interface Compartment {
  /** Of its first cell, which is the one at the back on the left. */
  name: string;
  row: number;
  column: number;
  rows: number;
  columns: number;
}

const cellName = (row: number, column: number) => `${rowName(row)}${column + 1}`;

function readCell(name: string) {
  const [, row, column] = /^([A-Z])([1-9]\d?)$/.exec(name) ?? [];
  return row && column ? { row: row.charCodeAt(0) - 65, column: Number(column) - 1 } : undefined;
}

function readJoined(text: string): Compartment | undefined {
  const [from, to] = text.split(':').map(readCell);
  if (!from || !to || to.row < from.row || to.column < from.column) return undefined;
  return { name: cellName(from.row, from.column), ...from, rows: to.row - from.row + 1, columns: to.column - from.column + 1 };
}

const holds = (part: Compartment, row: number, column: number) =>
  row >= part.row && row < part.row + part.rows && column >= part.column && column < part.column + part.columns;

/** From the back to the front, and from left to right. */
export function compartmentsOf({ rows, columns, joined = [] }: Grid): Compartment[] {
  const large = joined.flatMap((text) => readJoined(text) ?? []);
  return Array.from({ length: rows * columns }, (_, index) => ({ row: Math.floor(index / columns), column: index % columns })).flatMap(({ row, column }) => {
    const part = large.find((each) => holds(each, row, column));
    if (!part) return [{ name: cellName(row, column), row, column, rows: 1, columns: 1 }];
    return part.row === row && part.column === column ? [part] : [];
  });
}

/** Whether every joined compartment is a rectangle in the case, and none of them share a cell. */
export function isGrid({ rows, columns, joined = [] }: Grid): boolean {
  const taken = new Set<string>();
  return joined.every((text) => {
    const part = readJoined(text);
    if (!part || part.rows * part.columns < 2 || part.row + part.rows > rows || part.column + part.columns > columns) return false;
    for (let row = part.row; row < part.row + part.rows; row++) {
      for (let column = part.column; column < part.column + part.columns; column++) {
        const cell = cellName(row, column);
        if (taken.has(cell)) return false;
        taken.add(cell);
      }
    }
    return true;
  });
}

/**
 * The name of the compartment that a cell is a part of now. A thing keeps its own cell, so taking out a divider and
 * putting it back changes nothing about where the things are.
 */
export function compartmentAt(grid: Grid | null | undefined, cell: string | null | undefined): string | undefined {
  const at = grid && cell ? readCell(cell) : undefined;
  if (!at || at.row >= grid!.rows || at.column >= grid!.columns) return undefined;
  return compartmentsOf(grid!).find((part) => holds(part, at.row, at.column))?.name;
}

const write = (grid: Grid, parts: Compartment[]): Grid => {
  const joined = parts.filter((part) => part.rows * part.columns > 1)
    .sort((a, b) => a.row - b.row || a.column - b.column)
    .map((part) => `${part.name}:${cellName(part.row + part.rows - 1, part.column + part.columns - 1)}`);
  return { rows: grid.rows, columns: grid.columns, ...(joined.length > 0 && { joined }) };
};

/** The same case with another number of compartments. What was joined stays so where there is still room for it. */
export const resizeGrid = (grid: Grid, size: Pick<Grid, 'rows' | 'columns'>): Grid =>
  write({ ...grid, ...size }, compartmentsOf(grid).filter((part) => part.row + part.rows <= size.rows && part.column + part.columns <= size.columns));

export interface Divider {
  /** The two cells beside it. */
  between: [string, string];
  isOut: boolean;
  /** Up and down, or from left to right. */
  isUpright: boolean;
  /** The cells that it is drawn on. An upright one stands at their right edge, and the others at their front. */
  row: number;
  column: number;
  rows: number;
  columns: number;
  /** The case after it was taken out or put back. */
  next: Grid;
}

/** Every divider that can be taken out or put back. One can go if what is on both sides of it makes a rectangle. */
export function dividersOf(grid: Grid): Divider[] {
  const parts = compartmentsOf(grid);
  const without = (...gone: Compartment[]) => parts.filter((part) => !gone.includes(part));
  return parts.flatMap((part): Divider[] => {
    const { row, column, rows, columns } = part;
    const beside = parts.find((other) => other.row === row && other.rows === rows && other.column === column + columns);
    const below = parts.find((other) => other.column === column && other.columns === columns && other.row === row + rows);
    const right = column + columns - 1;
    const front = row + rows - 1;
    return [
      ...(beside ? [{
        between: [cellName(row, right), beside.name] as [string, string], isOut: false, isUpright: true, row, column: right, rows, columns: 1,
        next: write(grid, [...without(part, beside), { ...part, columns: columns + beside.columns }]),
      }] : []),
      ...(below ? [{
        between: [cellName(front, column), below.name] as [string, string], isOut: false, isUpright: false, row: front, column, rows: 1, columns,
        next: write(grid, [...without(part, below), { ...part, rows: rows + below.rows }]),
      }] : []),
      ...Array.from({ length: columns - 1 }, (_, index) => ({
        between: [cellName(row, column + index), cellName(row, column + index + 1)] as [string, string], isOut: true, isUpright: true,
        row, column: column + index, rows: 1, columns: 1,
        next: write(grid, [...without(part), { ...part, columns: index + 1 },
          { ...part, name: cellName(row, column + index + 1), column: column + index + 1, columns: columns - index - 1 }]),
      })),
      ...Array.from({ length: rows - 1 }, (_, index) => ({
        between: [cellName(row + index, column), cellName(row + index + 1, column)] as [string, string], isOut: true, isUpright: false,
        row: row + index, column, rows: 1, columns: 1,
        next: write(grid, [...without(part), { ...part, rows: index + 1 },
          { ...part, name: cellName(row + index + 1, column), row: row + index + 1, rows: rows - index - 1 }]),
      })),
    ];
  });
}
