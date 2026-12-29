export const DATE_LABELS = { best_by: 'Best by', use_by: 'Use by', expires: 'Expires' } as const;
export type DateKind = keyof typeof DATE_LABELS;
export const SOON_DAYS = 14;

export interface Lot {
  number: string;
  kind: DateKind;
  date: string;
  quantity: number;
}

export interface LotChange {
  action: 'take' | 'stow' | 'count' | 'discard';
  lot: Lot;
  amount: number;
  /** Where to stow something that was used up. Without it, that goes back into its last place. */
  to?: string | undefined;
}

/** Everything that was typed for something new, once that turned out to be known and used up. */
export interface LotRestock {
  action: 'restock';
  food: boolean;
  lots: Lot[];
  to?: string | undefined;
}

export function today(now = new Date()): string {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

/** The year that two digits stand for, which is at most 50 years ahead. */
export function fullYear(digits: number): number {
  const latest = new Date().getFullYear() + 50;
  return latest - (latest - digits) % 100;
}

/** A browser takes 27 in a date for the year 27. */
export const wholeYear = (date: string) =>
  /^00\d\d-/.test(date) ? fullYear(Number(date.slice(0, 4))) + date.slice(4) : date;

export function lastDay(date: string): string {
  if (date.length !== 7) return date;
  const first = new Date(`${date}-01T00:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() + 1, 0);
  return first.toISOString().slice(0, 10);
}

export const daysLeft = (lot: Pick<Lot, 'date'>, day = today()) => (Date.parse(lastDay(lot.date)) - Date.parse(day)) / 86_400_000;

export function dateStatus(lot: Pick<Lot, 'date'>, day = today()): 'past' | 'soon' | null {
  if (!lot.date) return null;
  const days = daysLeft(lot, day);
  return days < 0 ? 'past' : days <= SOON_DAYS ? 'soon' : null;
}

export const lotStatus = (lot: Lot, day = today()) => lot.quantity ? dateStatus(lot, day) : null;

const month = new Intl.DateTimeFormat('en', { year: 'numeric', month: 'short', timeZone: 'UTC' });
const day = new Intl.DateTimeFormat('en', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });

export function printedDate(date: string): string {
  const format = date.length === 7 ? month : day;
  return format.format(Date.parse(lastDay(date)));
}

export const dateLabel = (lot: Lot) => lot.date ? `${DATE_LABELS[lot.kind]} ${printedDate(lot.date)}` : 'No date';

export const lotLabel = (lot: Lot) => [lot.number && `Lot ${lot.number}`, dateLabel(lot)].filter(Boolean).join(' · ');

export const lotKey = (lot: Lot) => JSON.stringify([lot.number, lot.date, lot.date && lot.kind]);
export const totalOf = (lots: Lot[]) => lots.reduce((total, lot) => total + lot.quantity, 0);
