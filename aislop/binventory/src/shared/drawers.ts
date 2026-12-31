import type { Grid, Toolbox } from './cases.js';
import type { PathNode, Thing } from './types.js';

export interface DrawerRow {
  columns: number;
  height: number;
}

export const MAX_ROWS = 26;
export const MAX_COLUMNS = 12;
export const isTower = (rows: DrawerRow[]) => rows.length > 1 && rows.every(row => row.columns === 1);
export const rowName = (row: number) => String.fromCharCode(65 + row);
export const drawerPlaces = (rows: DrawerRow[]) => rows.map(({ columns }, index) =>
  Array.from({ length: columns }, (_, column) => `${rowName(index)}${column + 1}`));

const sizeOf = ({ columns, height }: DrawerRow) => `${columns}x${height}`;

export function drawerSize(rows: DrawerRow[] | null | undefined, place: string) {
  const row = rows?.[place.charCodeAt(0) - 65];
  return row && Number(place.slice(1)) <= row.columns ? sizeOf(row) : undefined;
}

/** What has numbered or lettered places for bins of their own: an organizer for drawers, or a toolbox for cases. */
export type Frame = Pick<PathNode, 'organizer' | 'toolbox'>;
export const isFrame = ({ organizer, toolbox }: Frame) => Boolean(organizer ?? toolbox);

/** The size of every case. All of them go into every toolbox. */
export const CASE_SIZE = 'case';
const slotsIn = ({ slots }: Toolbox) => Array.from({ length: slots }, (_, index) => String(index + 1));

/** All places of a frame in order. */
export const framePlaces = ({ organizer, toolbox }: Frame) => (toolbox ? slotsIn(toolbox) : drawerPlaces(organizer ?? []).flat());

export const sizeAt = ({ organizer, toolbox }: Frame, place: string) =>
  toolbox ? (slotsIn(toolbox).includes(place) ? CASE_SIZE : undefined) : drawerSize(organizer, place);

/** A size only means something between rows that have it, so a bin from other rows goes anywhere. A toolbox takes only cases. */
export const fitsFrame = ({ drawerSize: size, grid }: Pick<Thing, 'drawerSize'> & { grid?: Grid }, frame: Frame, place: string) =>
  frame.toolbox ? Boolean(grid) : !size || size === drawerSize(frame.organizer, place) || !frame.organizer?.some((row) => sizeOf(row) === size);

export const looseIn = (contents: Thing[], frame: Frame) =>
  contents.filter((thing) => thing.drawer && sizeAt(frame, thing.drawer) !== thing.drawerSize);
