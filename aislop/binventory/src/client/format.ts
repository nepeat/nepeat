import { DEFAULT_CURRENCY, formatMoney, parseMoney } from '../shared/money.js';
import type { HistoryEvent, State, Thing } from '../shared/types.js';

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const calendar = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });

export const formatDate = (date: string) => calendar.format(new Date(`${date}T00:00`));

const UNITS = [
  ['year', 365 * 24 * 60],
  ['month', 30 * 24 * 60],
  ['day', 24 * 60],
  ['hour', 60],
  ['minute', 1],
] as const;

export function ago(time: number): string {
  const minutes = (Date.now() - time) / 60_000;
  const unit = UNITS.find(([, size]) => minutes >= size);
  return unit ? relative.format(-Math.floor(minutes / unit[1]), unit[0]) : 'just now';
}

export function today(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function parsePrice(text: string, currency: string): number | null {
  if (!text.trim()) return null;
  const price = parseMoney(text, currency);
  if (price === null || price < 0) throw new Error('Enter a valid price, such as 12.50.');
  return price;
}

export const STATE_NAMES: Record<State, string> = {
  stored: 'Stored',
  in_use: 'In use',
  for_sale: 'To sell',
  sold: 'Sold',
  given_away: 'Given away',
  thrown_out: 'Thrown out',
};

const TYPE_NAMES = { location: 'Location', bin: 'Bin', asset: 'Asset', consumable: 'Consumable' } as const;

export const describeType = (thing: Pick<Thing, 'type' | 'portable'>) =>
  thing.type === 'location' || thing.type === 'bin'
    ? `${TYPE_NAMES[thing.type]}, ${thing.portable ? 'portable' : 'stationary'}`
    : TYPE_NAMES[thing.type];

export const describeThing = (thing: Thing) =>
  [
    thing.name,
    thing.code,
    describeType(thing),
    describeStock(thing),
    thing.state !== 'stored' && STATE_NAMES[thing.state],
    thing.sighting !== 'seen' && thing.sighting,
    thing.path.length > 0 && `in ${thing.path.map((node) => node.name).join(', ')}`,
  ]
    .filter(Boolean)
    .join(', ');

export function describeStock(thing: Thing): string | null {
  if (thing.type !== 'consumable') return null;
  if (thing.quantity !== null) return thing.quantity === 0 ? 'Out' : `${thing.quantity} left`;
  return { plenty: 'Plenty', low: 'Low', out: 'Out' }[thing.level ?? 'plenty'];
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
export const describeContents = (count: number) => (count === 0 ? 'Empty' : plural(count, 'thing') + ' inside');

export function describeEvent({ type, from, to, detail }: HistoryEvent): string {
  const place = to ? to.name : 'the top level';
  switch (type) {
    case 'added':
      return to ? `Added to ${to.name}` : 'Added';
    case 'stowed':
      return `Stowed in ${place}`;
    case 'moved':
      return `Moved from ${from ? from.name : 'the top level'} to ${place}`;
    case 'found':
      return from && from.code !== to?.code
        ? `Found in ${place} during a count, was recorded in ${from.name}`
        : `Found in ${place} during a count`;
    case 'missed':
      return `Not seen when counting ${from?.name}, now ${detail.sighting}`;
    case 'counted':
      return `Counted: ${detail.confirmed} confirmed, ${detail.found} found, ${detail.missed} missing`;
    case 'picked':
      if (detail.take !== undefined) return `Took ${detail.take}, ${detail.left} left`;
      return detail.level ? `Used some, now ${detail.level}` : 'Taken into use';
    case 'restocked':
      return detail.add !== undefined ? `Added ${detail.add}, ${detail.left} now` : `Restocked, now ${detail.level}`;
    case 'liquidated':
      if (detail.state === 'stored') return 'Kept after all';
      if (detail.state === 'for_sale') return 'Put up for sale';
      if (detail.priceCents !== undefined) return `Sold for ${formatMoney(detail.priceCents, detail.currency ?? DEFAULT_CURRENCY)}`;
      return STATE_NAMES[detail.state ?? 'sold'];
    case 'removed':
      return 'Deleted';
  }
}
