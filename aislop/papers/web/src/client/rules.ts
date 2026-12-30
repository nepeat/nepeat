import type { Card, Catalog, Day, Key, Line, Money, Paper, Results, Value } from '../shared/types.js';

const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'long' });
const dayFormat = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
export const monthName = (key: string) => monthFormat.format(new Date(`${key}-01T12:00`));
export const weekday = (day: Day) => dayFormat.format(new Date(`${day}T12:00`));
export const periodName = (key: string) => key.length === 4 ? key : `${monthName(key)} ${key.slice(0, 4)}`;
export const short = (day: Day) => day.length < 10 ? periodName(day) : `${monthName(day.slice(0, 7)).slice(0, 3)} ${Number(day.slice(8))}`;
export const long = (day: Day) => day.length < 10 ? periodName(day) : `${short(day)}, ${day.slice(0, 4)}`;
/** Where it stands among the others. */
export const placed = (doc: Card) => doc.date ?? doc.added;
/** The upload day never looks like the date of the paper. */
export const dated = (doc: Card, format: (day: Day) => string) => doc.date ? format(doc.date) : doc.added && `Added ${format(doc.added)}`;
export function lastDay(date: string) {
  if (date.length === 4) return `${date}-12-31`;
  if (date.length === 10) return date;
  const day = new Date(`${date}-01T00:00:00Z`);
  day.setUTCMonth(day.getUTCMonth() + 1, 0);
  return day.toISOString().slice(0, 10);
}
export const pageCount = (n: number) => n === 1 ? '1 page' : `${n} pages`;
export const monthIndex = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7) || 1) - 1;
export const monthKey = (n: number) => `${String(Math.floor(n / 12)).padStart(4, '0')}-${String(n % 12 + 1).padStart(2, '0')}`;

export function timeline({ today, papers }: Catalog) {
  const inOrder = papers.flatMap(doc => {
    const day = placed(doc);
    return day ? [{ doc, day }] : [];
  }).sort((a, b) => b.day.localeCompare(a.day));
  const months = new Map<string, Card[]>();
  for (const { doc, day } of inOrder) {
    const key = day.slice(0, 7);
    if (!months.has(key)) months.set(key, []);
    months.get(key)!.push(doc);
  }
  const ahead = papers.flatMap(doc => (['due', 'ends'] as const).flatMap(kind => {
    const date = doc[kind];
    if (!date) return [];
    const deadline = lastDay(date);
    return deadline > today && monthIndex(deadline) <= monthIndex(today) + 6 ? [{ doc, date, deadline, kind }] : [];
  })).sort((a, b) => b.deadline.localeCompare(a.deadline));
  return { months, ahead };
}

export type Timeline = ReturnType<typeof timeline>;

/** `all`: every paper gets a shelf, in the order given, and not only those that belong in the library. */
export function shelves(papers: Card[], all = false) {
  const makers = new Map<string, number>();
  const groups = new Map<string, { name: string; thing?: Card['thing']; papers: Card[] }>();
  const kinds: Record<string, string> = { Recipe: 'Recipes', Certificate: 'Certificates', Manual: 'Manuals', Datasheet: 'Datasheets', Note: 'Notes', Postcard: 'Postcards', Paystub: 'Paystubs', Photo: 'Photos',
    ...all ? { Bill: 'Bills', Receipt: 'Receipts', Letter: 'Letters', Statement: 'Statements', Contract: 'Contracts', Warranty: 'Warranties', Reference: 'References' } : {} };
  const onShelf = (p: Card) => all || !p.date || ['Manual', 'Datasheet', 'Reference'].includes(p.kind);
  const library = papers.filter(onShelf);
  for (const doc of library) {
    const maker = doc.maker || doc.sender;
    if (!doc.thing && maker) makers.set(maker, (makers.get(maker) ?? 0) + 1);
  }
  for (const doc of library) {
    const maker = doc.maker || doc.sender;
    const byMaker = maker && makers.get(maker)! > 1;
    const name = doc.thing?.name ?? (byMaker ? maker : kinds[doc.kind] ?? doc.kind);
    const key = doc.thing ? `thing:${doc.thing.tag}` : byMaker ? `maker:${maker}` : `kind:${doc.kind}`;
    if (!groups.has(key)) groups.set(key, { name, thing: doc.thing, papers: [] });
    groups.get(key)!.papers.push(doc);
  }
  if (all) return [...groups.values()];
  for (const shelf of groups.values()) {
    shelf.papers.sort((a, b) => b.pages - a.pages);
    if (shelf.thing) shelf.papers.push(...papers.filter(p => !onShelf(p) && p.thing?.tag === shelf.thing?.tag));
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function searchState(input: string, settled: string, results?: Results) {
  if (!input.trim()) return 'idle';
  if (input.trim() !== settled || !results) return 'typing';
  return results.found.length || results.almost.length ? 'found' : 'empty';
}

export const isDate = (key: Key) => ['date', 'due', 'ends'].includes(key);
export const isAmount = (key: Key) => key === 'amount' || key === 'gross' || key.startsWith('line:');
export const label = (key: Key, kind?: string) => key === 'amount' && kind === 'Paystub' ? 'Net'
  : key.startsWith('line:') ? 'Amount' : key[0]!.toUpperCase() + key.slice(1);
export const valueOf = (p: Paper, key: Key): Value | undefined =>
  key.startsWith('line:') ? p.lines?.find(line => line.key === key)?.amount : p.fields[key as keyof Paper['fields']];

export function money(amount: Money, symbol = true) {
  const currency = amount.slice(0, 3);
  const style = symbol ? 'currency' : 'decimal';
  const precision = amount.split('.')[1]?.length ?? 0;
  return Number(amount.slice(3)).toLocaleString('en-US', { style, currency, minimumFractionDigits: precision, maximumFractionDigits: precision });
}

export function about(usd: number) {
  const digits = Math.abs(usd) < 1 ? 2 : 0;
  return `about ${usd.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** Text with every second part being one of the words. Japanese and Chinese have no space around a word. */
export function marked(text: string, words: string[]) {
  const terms = words.filter(word => word.trim()).sort((a, b) => b.length - a.length)
    .map(word => word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'));
  if (!terms.length) return [text];
  const letter = '[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{N}]';
  return text.split(new RegExp(`(?<!${letter})(${terms.join('|')})(?!${letter})`, 'giu'));
}

/** Years between two names on the strip, so that one old certificate does not push them over each other. */
export const yearStep = (years: number, room: number) => [1, 2, 5, 10, 20].find(step => years / step <= room) ?? 50;

export function difference(total: Money, lines: Line[]) {
  if (!lines.length || lines.some(line => !line.amount.value || line.amount.value.slice(0, 3) !== total.slice(0, 3))) return null;
  const precision = Math.max(...[total, ...lines.map(l => l.amount.value!)].map(m => m.split('.')[1]?.length ?? 0));
  const units = (m: Money) => {
    const [whole, fraction = ''] = m.slice(3).split('.');
    return BigInt(whole + fraction.padEnd(precision, '0'));
  };
  const diff = lines.reduce((rest, line) => rest - units(line.amount.value!), units(total));
  if (!diff) return null;
  const digits = (diff < 0 ? -diff : diff).toString().padStart(precision + 1, '0');
  return total.slice(0, 3) + (diff < 0 ? '-' : '') + (precision ? `${digits.slice(0, -precision)}.${digits.slice(-precision)}` : digits);
}

export function shown(key: Key, value: string | null) {
  if (!value) return `No ${label(key).toLowerCase()}`;
  return isDate(key) ? long(value) : isAmount(key) ? money(value) : value;
}
