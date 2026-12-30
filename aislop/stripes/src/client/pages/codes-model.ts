/** What a code on screen or on a sheet stands for, and the sheet itself. */
import { group, settingCode, COMBINED } from '../../barcode/setting-code.js';
import { allowed as fits, command, COMMANDS, defaultOf, riskOf, settingById, type Back, type Command, type Risk, type Setting } from '../../data/catalogue.js';

/** A setting's value, a command with the digits typed after it, or null for a page break. */
export type Entry = [number, number] | [string] | [string, string] | null;

export interface Sheet {
  title: string;
  note: string;
  small: boolean;
  /** Factory defaults ahead of everything. */
  reset: boolean;
  combine: boolean;
  items: Entry[];
}

export const RESET = 'set-factory-defaults';
export { fits };

export const emptySheet = (): Sheet => ({ title: '', note: '', small: false, reset: false, combine: false, items: [] });

export interface Code {
  name: string;
  value: string;
  /** Setting barcodes in the order they are scanned, without FNC3. */
  codes: string[];
  risk: Risk;
  why?: string;
  back?: Back;
  /** No setting barcode is read after this one. */
  mutes?: boolean;
  untested?: boolean;
}

export const optionLabel = (setting: Setting, value: number) =>
  setting.options?.find(option => option.value === value)?.label ?? [value, setting.range?.unit].join(' ').trim();

const digitCodes = (digits: string) => [...digits].map(digit => command(`digit-${digit}`)!.code);

export function resolve(entry: Exclude<Entry, null>): Code | undefined {
  const [key, argument] = entry;
  if (typeof key === 'string') {
    const one = command(key);
    if (!one) return undefined;
    const typed = typeof argument === 'string' && one.digits && /^\d+$/.test(argument) ? argument.padStart(one.digits, '0') : '';
    if (typed && typed.length !== one.digits) return undefined;
    return { name: one.name, value: typed, codes: [one.code, ...digitCodes(typed)], risk: one.risk, why: one.why, back: one.back, mutes: one.mutes };
  }
  const setting = settingById(key);
  if (!setting || typeof argument !== 'number') return undefined;
  const risk = riskOf(setting, argument);
  const about = {
    name: setting.name, value: optionLabel(setting, argument), risk,
    ...(risk !== 'none' && { why: setting.why, back: setting.back, mutes: setting.mutes }),
  };
  if (setting.entry === 'digits') {
    const typed = String(argument).padStart(setting.digits ?? 0, '0');
    if (!setting.code || !fits(argument, setting) || !/^\d+$/.test(typed) || (setting.digits && typed.length !== setting.digits)) return undefined;
    return { ...about, codes: [setting.code, ...digitCodes(typed)] };
  }
  const code = fits(argument, setting) ? settingCode(key, argument, setting.type) : undefined;
  return code ? { ...about, codes: [code] } : undefined;
}

/**
 * First the reset, then the rest, then what can stop reading, then host changes, then what can cut the link,
 * and at the very end what stops the reading of setting barcodes. Breaks stay with the rest.
 */
export function rank(entry: Entry): number {
  if (!entry) return 1;
  if (entry[0] === RESET || entry[0] === 'restore-defaults') return 0;
  const code = resolve(entry);
  return code?.mutes ? 5 : { none: 1, lockout: 2, host: 3, link: 4 }[code?.risk ?? 'none'];
}

export const arrange = (items: Entry[]) => items.map(entry => ({ entry, at: rank(entry) })).sort((a, b) => a.at - b.at).map(one => one.entry);

export interface Cell extends Code {
  /** Places in `items`; none for the reset that the sheet adds. */
  from: number[];
}

/** The pages of a sheet, as their page breaks cut them. */
export function layout(sheet: Sheet): Cell[][] {
  const pages: Cell[][] = [[]];
  if (sheet.reset && !sheet.items.some(entry => entry?.[0] === RESET)) pages[0]!.push({ ...resolve([RESET])!, from: [] });
  let open: { cell: Cell; text: string } | undefined;
  sheet.items.forEach((entry, index) => {
    if (!entry) {
      pages.push([]);
      open = undefined;
      return;
    }
    const code = resolve(entry);
    if (!code) return;
    const groups = sheet.combine && code.risk === 'none' && typeof entry[0] === 'number' && code.codes.length === 1 ? group(entry[0], code.codes[0]!) : undefined;
    if (groups && open && open.text.length + groups.length <= COMBINED) {
      open.text += groups;
      Object.assign(open.cell, { name: `${open.cell.name}, ${code.name}`, value: `${open.cell.value}, ${code.value}`, codes: [open.text], untested: true });
      open.cell.from.push(index);
      return;
    }
    const cell: Cell = { ...code, from: [index] };
    pages.at(-1)!.push(cell);
    open = groups ? { cell, text: code.codes[0]! } : undefined;
  });
  return pages.filter(page => page.length);
}

/** Lengths are not set one by one: a command takes both numbers of a code type. */
function lengths(values: Map<number, number>, model: string): { entries: Entry[]; used: Set<number> } {
  const entries: Entry[] = [];
  const used = new Set<number>();
  const pairs = new Map(COMMANDS.filter(one => one.sets?.length === 2).map(one => [one.sets!.join(), one.sets!]));
  for (const [first, second] of pairs.values()) {
    const both = [first!, second!].map(id => ({ id, value: values.get(id), usual: Number(defaultOf(settingById(id)!, model)) }));
    if (both.every(one => one.value === undefined || one.value === one.usual)) continue;
    const [a, b] = both.map(one => one.value ?? one.usual) as [number, number];
    const kind = !a && !b ? 'any' : !b ? 'one' : a < b ? 'range' : 'two';
    const digits = kind === 'any' ? 0 : kind === 'one' ? 2 : 4;
    const one = COMMANDS.find((other: Command) => other.sets?.join() === [first, second].join() && other.digits === digits && other.key.endsWith(kind));
    if (!one) continue;
    used.add(first!).add(second!);
    entries.push(digits ? [one.key, [a, b].slice(0, digits / 2).map(value => String(value).padStart(2, '0')).join('')] : [one.key]);
  }
  return { entries, used };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A sheet for the values of a saved profile that differ from the defaults of `model`. */
export function fromValues(values: { id: number; value: unknown }[], model = ''): { items: Entry[]; skipped: number[] } {
  const numbers = new Map(values.flatMap(one => typeof one.value === 'number' ? [[one.id, one.value] as const] : []));
  const pairs = lengths(numbers, model);
  const items = [...pairs.entries];
  const skipped: number[] = [];
  for (const { id, value } of values) {
    const setting = settingById(id);
    if (!setting || pairs.used.has(id) || same(defaultOf(setting, model), value)) continue;
    if (typeof value === 'number' && resolve([id, value])) items.push([id, value]);
    else if (!COMMANDS.some(one => one.sets?.includes(id))) skipped.push(id);
  }
  return { items: arrange(items), skipped };
}

function isEntry(value: unknown): value is Entry {
  if (value === null) return true;
  if (!Array.isArray(value)) return false;
  const [key, argument] = value as unknown[];
  if (typeof key === 'number') return value.length === 2 && typeof argument === 'number';
  return typeof key === 'string' && (value.length === 1 || (value.length === 2 && typeof argument === 'string'));
}

export function readSheet(json: unknown): Sheet {
  const from = json as Partial<Sheet> | null;
  if (!from || !Array.isArray(from.items) || !from.items.every(isEntry)) throw new Error('Not a sheet');
  // A command without its digits would leave the scanner waiting for them.
  const items = from.items.filter(entry => !entry || (resolve(entry) && !(typeof entry[0] === 'string' && command(entry[0])!.digits && !entry[1])));
  return {
    title: String(from.title ?? ''), note: String(from.note ?? ''),
    small: from.small === true, reset: from.reset === true, combine: from.combine === true,
    items: arrange(items),
  };
}

/** For the address: JSON as base64url. */
export function pack(sheet: Sheet): string {
  const bytes = new TextEncoder().encode(JSON.stringify(sheet));
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function unpack(data: string): Sheet {
  const binary = atob(data.replaceAll('-', '+').replaceAll('_', '/'));
  return readSheet(JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, char => char.charCodeAt(0)))));
}
