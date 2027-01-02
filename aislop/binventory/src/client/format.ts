import { clearAsin, isGtin, pieceLabel, retailForms } from '../shared/amazon.js';
import { printAmount } from '../shared/amount.js';
import { completeCode, isPartOfCode, parsePartialCode } from '../shared/codes.js';
import { loanLabel } from '../shared/loans.js';
import { lotLabel, totalOf } from '../shared/lots.js';
import { DEFAULT_CURRENCY, formatMoney, parseMoney } from '../shared/money.js';
import { tagged } from '../shared/names.js';
import { pairingName } from '../shared/pairing.js';
import { isPlaceType, isShelf, isTier, isUsedUp, type ActivityEvent, type HistoryEvent, type State, type Thing } from '../shared/types.js';
import { plainNumber, unitKeys } from '../shared/units.js';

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

export { today } from '../shared/lots.js';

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

/** For where nothing else says that this is about the serial number. */
export const describeSerial = ({ serialNumber, serialUnknown }: Pick<Thing, 'serialNumber' | 'serialUnknown'>) =>
  serialNumber || (serialUnknown ? 'Serial number unknown' : 'No serial number');

export type LabelNumber = readonly [label: 'Serial' | 'Asset tag' | 'Number' | 'Barcode' | 'Old code' | 'ASIN', value: string];

export function labelNumbers({ serialNumber, assetTag }: Pick<Thing, 'serialNumber' | 'assetTag'>): LabelNumber[] {
  const numbers: LabelNumber[] = [];
  if (serialNumber) numbers.push(['Serial', serialNumber]);
  if (assetTag) numbers.push(['Asset tag', assetTag]);
  return numbers;
}

export function numbersForSearch(query: string) {
  const text = (completeCode(query, location.host) ?? clearAsin(query) ?? pieceLabel(query)?.identifier ?? query).replace(/["“”]/g, ' ').trim().replace(/\s+/g, ' ');
  const retail = retailForms(text);
  const phrase = text.toLowerCase();
  const keys = unitKeys(text).filter(Boolean);
  const part = parsePartialCode(phrase);
  const words = phrase.split(' ').slice(0, 10);

  return (thing: Thing) => {
    const numbers = labelNumbers(thing);
    const { identifiers = [], barcode, oldCode } = thing;
    const product = retail.length && thing.product?.partNumbers.find((value) => retail.includes(plainNumber(value).toUpperCase()));
    if (product) numbers.push([clearAsin(product) ? 'ASIN' : isGtin(product) ? 'Barcode' : 'Number', product]);
    if (product || !phrase || (!identifiers.length && !barcode && !oldCode)) return numbers;
    const other: LabelNumber[] = identifiers.map((value) => ['Number', value]);
    if (barcode) other.push(['Barcode', barcode]);
    if (oldCode) other.push(['Old code', oldCode]);
    const shown = `${thing.name} ${thing.serialNumber} ${thing.assetTag}`.toLowerCase();
    const unexplained = words.filter((word) => !shown.includes(word));
    const contains = ([label, value]: LabelNumber, word: string) =>
      value.toLowerCase().includes(word) || (label === 'Number' && plainNumber(value).includes(word));
    const match =
      other.find(([, value]) => value.toLowerCase() === phrase) ??
      other.find(([label, value]) => label === 'Number' && keys.includes(plainNumber(value))) ??
      other.find(([label]) => label === 'Old code' && part?.digits && isPartOfCode({ ...part, id: '' }, thing)) ??
      other.find((entry) => unexplained.length > 1 && unexplained.every((word) => contains(entry, word))) ??
      other.find((entry) => unexplained.some((word) => contains(entry, word)));
    if (match && !numbers.some(([, value]) => plainNumber(value) === plainNumber(match[1]))) numbers.push(match);
    return numbers;
  };
}

const TYPE_NAMES = { location: 'Location', bin: 'Bin', asset: 'Asset', consumable: 'Consumable' } as const;

export function describeType(thing: Pick<Thing, 'type' | 'portable' | 'tier' | 'oneOffKind' | 'slot' | 'binColor' | 'binLook' | 'food' | 'organizer' | 'toolbox' | 'grid' | 'drawerSize'>): string {
  if (thing.food) return 'Food';
  if (thing.oneOffKind) return thing.oneOffKind;
  if (thing.slot) return `Slot of a bin · ${thing.slot}` + (thing.binColor ? ` · ${thing.binColor}` : '');
  if (isTier(thing)) return 'Level of a shelf';
  const name = isShelf(thing) ? 'Shelf' : thing.binLook === 'ammo' ? 'Ammo case' : thing.organizer ? 'Organizer' : thing.toolbox ? 'Toolbox' : thing.grid ? 'Case' : thing.drawerSize ? 'Drawer' : TYPE_NAMES[thing.type];
  return isPlaceType(thing.type) ? [name, thing.portable ? 'portable' : 'stationary', thing.binColor].filter(Boolean).join(', ') : name;
}

export const describeThing = (thing: Thing) =>
  [
    tagged(thing),
    describeType(thing),
    describeStock(thing),
    thing.state !== 'stored' && !isUsedUp(thing) && STATE_NAMES[thing.state],
    thing.sighting !== 'seen' && !isUsedUp(thing) && thing.sighting,
    thing.loan ? loanLabel(thing.loan) : thing.path.length > 0 && `${isUsedUp(thing) ? 'last in' : 'in'} ${[...thing.path.map(tagged), ...(thing.compartment ? [thing.compartment] : [])].join(', ')}`,
  ]
    .filter(Boolean)
    .join(', ');

export function describeStock(thing: Thing): string | null {
  if (thing.type !== 'consumable') return null;
  if (thing.loan?.remaining) return [thing.quantity && `${thing.quantity} left`, `${thing.loan.remaining} lent`].filter(Boolean).join(' · ');
  if (thing.estimate) return `${printAmount(thing)} · ${thing.level === 'low' ? 'Low' : 'Plenty'}`;
  if (thing.quantity !== null) return thing.quantity === 0 ? 'Out' : `${thing.quantity} left`;
  return { plenty: 'Plenty', low: 'Low', out: 'Out' }[thing.level ?? 'plenty'];
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
export const countLabels = (count: number) => plural(count, 'label');

export function describeTape(millimetres: number): string {
  const centimetres = Math.round(millimetres / 10);
  return centimetres < 100 ? `${centimetres} cm` : `${Number((centimetres / 100).toFixed(1))} m`;
}

export const describeCount = (count: number) => (count === 0 ? 'Empty' : plural(count, 'thing'));
export const describeContents = (count: number) => describeCount(count) + (count === 0 ? '' : ' inside');

const LOT_ACTIONS: Partial<Record<HistoryEvent['type'], string>> = {
  picked: 'Took',
  restocked: 'Added',
  counted: 'Counted',
  discarded: 'Discarded',
  restored: 'Restored',
};

/** A drawer or a compartment by its name, or the slot of a toolbox. */
const spotOf = (drawer: string | undefined, compartment: string | undefined) =>
  [drawer && /^\d/.test(drawer) ? `slot ${drawer}` : drawer, compartment].filter(Boolean).join(', ');

const describeChanges = (changes: NonNullable<HistoryEvent['detail']['changes']>) =>
  changes.map(({ field, before, after }) => `${field}: ${before || '—'} → ${after || '—'}`).join(' · ');

export function describeEvent(event: ActivityEvent): string {
  if ('subject' in event) {
    if (event.changes) return describeChanges(event.changes);
    return `${event.deleted ? 'Deleted' : 'Edited'} ${event.subject}`;
  }
  const { type, from, to, detail } = event;
  const [was, is] = [spotOf(detail.fromDrawer, detail.fromCompartment), spotOf(detail.toDrawer, detail.toCompartment)];
  const place = to && tagged(to) + (is && `, ${is}`);
  const previous = from && tagged(from) + (was && `, ${was}`);
  const action = detail.correctionUndone ? 'Undid count, back to' : LOT_ACTIONS[type];
  const amount = detail.estimate ?? detail.left;
  const stock = [amount, detail.level].filter((part) => part !== undefined).join(' · ');
  if (detail.lot && action) {
    const where = type === 'discarded' || type === 'restored' ? detail.place || (from && tagged(from)) || place : type === 'restocked' && from && place;
    return [`${action} ${detail.lot.quantity}`, lotLabel(detail.lot), `${detail.left} left in all`, where].filter(Boolean).join(' · ');
  }
  if (detail.lots && action) {
    const lots = detail.lots.map((lot) => `${lot.quantity} × ${lotLabel(lot)}`);
    const amount = (type === 'counted' ? detail.left : undefined) ?? totalOf(detail.lots);
    return [`${action} ${amount} in all`, ...lots, type === 'restocked' && from && place && `in ${place}`].filter(Boolean).join('; ');
  }
  switch (type) {
    case 'lent': {
      const { borrower, quantity, note, due } = detail.loan!;
      return [`Lent ${quantity ? `${quantity} ` : ''}to ${borrower}`, due && `Due ${formatDate(due)}`, note].filter(Boolean).join(' · ');
    }
    case 'returned': {
      const who = detail.loan!.borrower;
      const back = detail.add === 0 ? `None back from ${who}` : `${detail.add ? `${detail.add} back` : 'Back'} from ${who}`;
      return [back, detail.add !== 0 && place, from && `The rest moved from ${tagged(from)}`, detail.remaining && `${detail.remaining} still lent`, detail.writtenOff && `${detail.writtenOff} kept`]
        .filter(Boolean).join(' · ');
    }
    case 'loan_undone':
      return `Undid loan to ${detail.loan!.borrower}`;
    case 'added': {
      const added = detail.binColor ? `Added ${detail.binColor} bin` : detail.estimate ? `Added ${stock}` : 'Added';
      return to ? `${added} to ${place}` : added;
    }
    case 'edited':
      if (detail.changes) return (detail.viaType ? 'Renamed through type · ' : '') + describeChanges(detail.changes);
      if (detail.tagChange) {
        const { added, removed, undone, household } = detail.tagChange;
        if (undone) return 'Undid a tag change';
        if (household) return added.length ? `Renamed tag ${removed[0]} to ${added[0]}` : `Deleted tag ${removed[0]}`;
        return [added.length && `Tagged with ${added.join(', ')}`, removed.length && `Removed ${removed.join(', ')}`].filter(Boolean).join(' · ');
      }
      if (detail.noteChange) return { added: 'Added a note', edited: 'Edited a note', removed: 'Removed a note', undone: 'Undid a note change' }[detail.noteChange];
      if (detail.toolbox !== undefined) return detail.toolbox ? `Has ${plural(detail.toolbox.slots, 'slot')} for cases now` : 'Removed the slots for cases';
      if (detail.grid !== undefined) return detail.grid ? 'Changed compartments' : 'Removed compartments';
      return detail.organizer === null ? 'Removed rows' : detail.organizer ? 'Changed drawer rows' : 'Edited details';
    case 'attached': return 'Attached a photo';
    case 'queued': return 'Queued a label';
    case 'bin_color':
      if (!detail.binColor) return `Cleared bin color (was ${detail.previousBinColor})`;
      return detail.previousBinColor ? `Changed bin color from ${detail.previousBinColor} to ${detail.binColor}` : `Set bin color to ${detail.binColor}`;
    case 'attribute': {
      const { name, type, value } = detail.attribute!;
      if (value === null) return `Cleared ${name}`;
      if (pairingName(name)) return `Updated ${name}`;
      if (type === 'boolean') return `${name}: ${value === 'true' ? 'Yes' : 'No'}`;
      return `${name}: ${type === 'date' ? formatDate(value) : value}`;
    }
    case 'stowed':
      return `Stowed in ${place}`;
    case 'moved':
      if (!to) return from ? `Moved out of ${previous}` : 'Moved';
      if (from?.id === to.id && was && !is) return `Left loose in ${place} from ${was}`;
      return from ? `Moved from ${previous} to ${place}` : `Moved to ${place}`;
    case 'found':
      return from && from.id !== to?.id
        ? `Found in ${place} during a count, was recorded in ${previous}`
        : `Found in ${place} during a count`;
    case 'missed':
      return `Not seen when counting ${from && tagged(from)}, now ${detail.sighting}`;
    case 'counted':
      if (detail.previousQuantity !== undefined || detail.previousEstimate) {
        return `${detail.correctionUndone ? 'Undid count correction' : 'Corrected count'} from ${detail.previousEstimate ?? detail.previousQuantity} to ${amount}`;
      }
      if (stock) return `Counted: ${stock}`;
      return `Counted: ${detail.confirmed} confirmed, ${detail.found} found, ${detail.missed} missing`;
    case 'picked':
      if (detail.take !== undefined) return `Took ${detail.take}, ${amount} left`;
      return detail.level ? `Used some, now ${stock}` : 'Taken into use';
    case 'restocked': {
      const added = detail.add !== undefined ? `Added ${detail.add}, ${amount} now` : `Restocked, now ${stock}`;
      return from && place ? `${added}, in ${place}` : added;
    }
    case 'liquidated':
      if (detail.state === 'stored') return 'Kept after all';
      if (detail.state === 'for_sale') return 'Put up for sale';
      if (detail.priceCents !== undefined) return `Sold for ${formatMoney(detail.priceCents, detail.currency ?? DEFAULT_CURRENCY)}`;
      return STATE_NAMES[detail.state ?? 'sold'];
    case 'removed':
      return detail.tier && from ? `Taken off ${tagged(from)}` : 'Deleted';
    default:
      return 'Updated';
  }
}
