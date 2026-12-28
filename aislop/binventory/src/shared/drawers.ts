import type { Thing } from './types.js';

export interface DrawerRow {
  columns: number;
  height: number;
}

export const MAX_ROWS = 26;
export const MAX_COLUMNS = 12;
export const rowName = (row: number) => String.fromCharCode(65 + row);
export const drawerPlaces = (rows: DrawerRow[]) => rows.map(({ columns }, index) =>
  Array.from({ length: columns }, (_, column) => `${rowName(index)}${column + 1}`));

export function drawerSize(rows: DrawerRow[] | null | undefined, place: string) {
  const row = rows?.[place.charCodeAt(0) - 65];
  return row && Number(place.slice(1)) <= row.columns ? `${row.columns}x${row.height}` : undefined;
}

export const looseDrawers = (contents: Thing[], rows: DrawerRow[] | null) =>
  contents.filter((thing) => thing.drawer && drawerSize(rows, thing.drawer) !== thing.drawerSize);
