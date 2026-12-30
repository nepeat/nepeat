export interface Item {
  code: string;
  count: number;
  target?: number;
}

export interface List {
  id: string;
  name: string;
  /** Each code counts only once. */
  unique: boolean;
  items: Item[];
  /** What an item was before each change, newest last. */
  undo: { code: string; before?: Item; index: number }[];
}

export interface Stock {
  lists: List[];
  active: string;
  /** Known names per code, shared by all lists. */
  names: Record<string, string>;
}

export const newList = (id: string, name: string, items: Item[] = []): List => ({ id, name, unique: false, items, undo: [] });
export const emptyStock = (): Stock => ({ lists: [newList('1', 'List 1')], active: '1', names: {} });

/** Changes one item, or removes it with `undefined`, so that it can be taken back. */
export function change(list: List, code: string, to: Item | undefined): List {
  const index = list.items.findIndex(item => item.code === code);
  const before = list.items[index];
  const items = [...list.items];
  if (to) items.splice(index < 0 ? items.length : index, index < 0 ? 0 : 1, to);
  else if (before) items.splice(index, 1);
  return { ...list, items, undo: [...list.undo, { code, before, index }].slice(-200) };
}

export function undo(list: List): List {
  const last = list.undo.at(-1);
  if (!last) return list;
  const items = list.items.filter(item => item.code !== last.code);
  if (last.before) items.splice(last.index, 0, last.before);
  return { ...list, items, undo: list.undo.slice(0, -1) };
}

export type Outcome = 'known' | 'unknown' | 'duplicate';

export function scanned(list: List, code: string, names: Stock['names'], amount = 1): { list: List; outcome: Outcome } {
  const item = list.items.find(one => one.code === code);
  if (list.unique && item && item.count > 0) return { list, outcome: 'duplicate' };
  const count = list.unique ? 1 : (item?.count ?? 0) + amount;
  return { list: change(list, code, { ...item, code, count }), outcome: Object.hasOwn(names, code) ? 'known' : 'unknown' };
}

/** Spreadsheets run a cell that starts like a formula. */
const FORMULA = /^[=+@\t\r]|^-(?!\d)/;

const cell = (value: string | number) => {
  const text = String(value).replace(FORMULA, "'$&");
  return /[",\r\n;]|^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export function toCsv(list: List, names: Stock['names']): string {
  const rows = list.items.map(item => [item.code, names[item.code] ?? '', item.count, item.target ?? '']);
  return [['code', 'name', 'count', 'target'], ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function csvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const comma = clean.split('\n', 1)[0]!.includes(';') && !clean.split('\n', 1)[0]!.includes(',') ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  for (let at = 0; at < clean.length; at++) {
    const char = clean[at]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (clean[at + 1] === '"') field += clean[++at];
      else quoted = false;
    } else if (char === '"' && !field) quoted = true;
    else if (char === comma) { row.push(field); field = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && clean[at + 1] === '\n') at++;
      rows.push([...row, field]);
      row = [];
      field = '';
    } else field += char;
  }
  if (field || row.length) rows.push([...row, field]);
  return rows.filter(one => one.some(Boolean));
}

const amount = (text = '') => /^\s*\d+\s*$/.test(text) ? Number(text) : undefined;

/** Reads the export, or any file with a code in the first column. */
export function fromCsv(text: string): { items: Item[]; names: Stock['names'] } {
  const rows = csvRows(text).map(row => row.map(value => /^'[=+@\t\r-]/.test(value) ? value.slice(1) : value));
  const head = rows[0]?.map(value => value.trim().toLowerCase()) ?? [];
  const titled = head.includes('code');
  const column = (name: string, fallback: number) => titled ? head.indexOf(name) : fallback;
  const at = { code: column('code', 0), name: column('name', 1), count: column('count', 2), target: column('target', 3) };
  const items = new Map<string, Item>();
  const names: [string, string][] = [];
  for (const row of rows.slice(titled ? 1 : 0)) {
    const code = row[at.code];
    if (!code) continue;
    items.set(code, { code, count: amount(row[at.count]) ?? 0, target: amount(row[at.target]) });
    if (row[at.name]) names.push([code, row[at.name]!]);
  }
  if (!items.size) throw new Error('No codes in this file');
  return { items: [...items.values()], names: Object.fromEntries(names) };
}
