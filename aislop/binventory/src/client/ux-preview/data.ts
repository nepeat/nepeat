import { codeOf, ID_CHARACTERS, ID_LENGTH, isWholeId } from '../../shared/codes.js';
import { DEFAULT_CURRENCY } from '../../shared/money.js';
import type { Grid } from '../../shared/cases.js';
import { CASE_SIZE, drawerPlaces, drawerSize, type DrawerRow } from '../../shared/drawers.js';
import { today, type Lot } from '../../shared/lots.js';
import { slotsOf, type Split } from '../../shared/slots.js';
import { BIN_COLORS, LOOKS, type BinColor, type Door, type HistoryEvent, type Look, type OnLevel, type Product, type RackView, type Reference, type Thing, type ThingDetail } from '../../shared/types.js';
import { DEFAULT_ROWS } from '../drawers.js';
import type { PrintJob, PrintOverview } from '../../shared/printing.js';
import type { PrinterTarget } from '../../shared/printers.js';

/** Everything on the page is invented here. Nothing comes from an inventory. */

const DAY = 86_400_000;
const now = Date.now();
export const ago = (days: number) => now - days * DAY;
export const dayIn = (days: number) => today(new Date(now + days * DAY));

let last = 7;
/** The same IDs every time. */
function newId(): string {
  let id = '';
  while (id.length < ID_LENGTH) {
    last = (last * 48_271) % 2_147_483_647;
    id += ID_CHARACTERS[last % ID_CHARACTERS.length];
  }
  return isWholeId(id) ? id : newId();
}

export function thing(name: string, more: Partial<Thing> = {}): Thing {
  const invented: Thing = {
    id: newId(), code: '', type: 'asset', name, elevation: '', portable: true, sighting: 'seen', tier: null, look: null,
    description: '', oldCode: null, parent: null, path: [], state: 'stored', lastSeenAt: ago(3), lastCountedAt: null, contentCount: 0,
    countableCount: 0, holdsThings: false, product: null, serialNumber: '', serialUnknown: false, identifiers: [], assetTag: '',
    barcode: '', purchaseDate: null, priceCents: null, currency: DEFAULT_CURRENCY, seller: '', quantity: null, level: null,
    soldPriceCents: null, soldCurrency: DEFAULT_CURRENCY, disposedOn: null, createdAt: ago(120), ...more,
  };
  return { ...invented, code: codeOf(invented) };
}
const place = { holdsThings: true };
export const location = (name: string, more: Partial<Thing> = {}) => thing(name, { type: 'location', portable: false, ...place, ...more });
export const bin = (name: string, more: Partial<Thing> = {}) => thing(name, { type: 'bin', ...place, ...more });
export const supply = (name: string, more: Partial<Thing> = {}) => thing(name, { type: 'consumable', ...more });

/** Puts things in a place, one level at a time from the outside in. */
export function put<T extends Thing>(parent: Thing, ...things: T[]): T[] {
  for (const each of things) {
    each.parent = parent.id;
    each.path = [...parent.path, parent];
    parent.contentCount++;
  }
  return things;
}

export const referTo = ({ id, code, name }: Thing): Reference => ({ id, code, name });

const lot = (days: number, more: Partial<Lot> = {}): Lot => ({ number: '', kind: 'best_by', date: dayIn(days), quantity: 2, ...more });
export const PAST = lot(-6, { number: 'L-2207', kind: 'use_by' });
export const SOON = lot(8, { number: 'L-2291' });
export const LATER = lot(210, { number: 'L-2305', kind: 'expires', quantity: 5 });

export const house = location('House');
export const [garage, basement, kitchen] = put(house, location('Garage'), location('Basement'), location('Kitchen')) as [Thing, Thing, Thing];
export const car = location('Car', { portable: true, description: 'Usually in the driveway' });
export const cables = put(basement, bin('Cable tote', { binColor: 'blue', description: 'HDMI, USB and ethernet' }))[0]!;

export const product: Product = { id: 1, vendor: 'Example', name: 'Network card', model: 'NC-2', partNumbers: ['0ABCDE'] };
export const products = [
  { ...product, things: 3 },
  { id: 2, vendor: 'Example', name: 'Cordless drill', model: 'CD-18', partNumbers: ['012345678905'], things: 1 },
];
export const types = [
  ...products,
  { id: 3, vendor: 'Example Hardware', name: 'Tile saw', model: 'TS-7', partNumbers: [], things: 1 },
  { id: 4, vendor: '', name: 'USB cable', model: '', partNumbers: ['0CABLE1', '0CABLE2'], things: 12 },
];
export const drill = put(garage, thing('Cordless drill', {
  serialNumber: 'DR-5550192', assetTag: 'HOME-0002', product: products[1]!, purchaseDate: dayIn(-400), priceCents: 8999, seller: 'Example Hardware',
}))[0]!;
export const server = put(basement, thing('Rack server', {
  serialNumber: 'SRV-123456789', assetTag: 'HOME-0001', elevation: 'U5', holdsThings: true, description: '2U server for backups',
}))[0]!;
put(server, thing('Hard drive 8 TB', { serialNumber: 'ZX8-000451' }));
export const screws = put(garage, supply('Wood screws', { quantity: 140 }))[0]!;
export const beans = put(kitchen, supply('Black beans', { food: true, quantity: 9, lots: [PAST, SOON, LATER], firstDate: PAST }))[0]!;
export const milk = put(kitchen, supply('Oat milk', { food: true, quantity: 2, lots: [SOON], firstDate: SOON }))[0]!;
export const usedUp = put(kitchen, supply('Paper towels', { quantity: 0 }))[0]!;
export const usedUpFood = put(kitchen, supply('Rice', { food: true, quantity: 0, lots: [] }))[0]!;
export const manual = put(cables, thing('Drill manual', { oneOffKind: 'Manual' }))[0]!;
export const longName = 'Box of assorted adapters, chargers and spare parts for everything that is no longer in the house';
kitchen.directDates = [{ code: beans.code, date: PAST.date }, { code: milk.code, date: SOON.date }];

const loan = (borrower: string, root: Thing, more: Partial<NonNullable<Thing['loan']>> = {}) =>
  ({ id: root.id.charCodeAt(0), borrower, root: referTo(root), since: ago(12), lender: 1, home: referTo(garage), due: dayIn(9), ...more });
export const lent = put(garage, thing('Tile saw', { serialNumber: 'TS-104' }))[0]!;
lent.loan = loan('Robin', lent, { note: 'With the spare blade' });
export const lentPart = put(garage, supply('Extension cords', { quantity: 3 }))[0]!;
export const lentMember = put(garage, thing('Bike pump'))[0]!;
lentMember.loan = loan('Alex', lentMember, { member: 3 });
lentPart.loan = loan('Sam', lentPart, { quantity: 2, remaining: 2, due: dayIn(-2) });

export interface Frame {
  name: string;
  look: Look;
  portable: boolean;
  doors: number;
}

const DOORS = ['', ', one door', ', two doors'];
const LOOK_NAMES: Partial<Record<Look, string>> = { steel: 'Steel', wire: 'Wire', 'built-in': 'Built-in' };
/** Each look in every way that it can stand there. */
export const FRAMES: readonly Frame[] = LOOKS.flatMap((look): Frame[] => {
  const name = LOOK_NAMES[look] ?? look;
  return look === 'built-in'
    ? DOORS.map((text, doors) => ({ name: name + text, look, portable: false, doors }))
    : [false, true].map((portable) => ({ name: portable ? `${name}, on wheels` : name, look, portable, doors: 0 }));
});

/** Doors next to each other over all levels, from the lowest up. */
export const doorsOf = ({ doors }: Frame, levels: number): Door[] =>
  Array.from({ length: Math.min(doors, levels) }, (_, index, all = Math.min(doors, levels)) => ({
    from: Math.floor((index * levels) / all) + 1, to: Math.floor(((index + 1) * levels) / all),
  }));

const NAMES = ['Winter gear', 'Paint cans', 'Kites', 'Camping stove', 'Sleeping bags', 'Model trains', 'Spare tiles', 'Tent', 'Brushes', 'Lamp oil'];
/** What stands on a level. Its number decides what, so that no two next to each other look the same. */
function mixed(tier: number): Thing[] {
  const tote = (at: number) => bin(NAMES[(tier + at) % NAMES.length]!, { binColor: BIN_COLORS[(tier * 2 + at) % BIN_COLORS.length] });
  switch (tier % 5) {
    case 1: return [tote(0), tote(1), bin('Tool chest', { portable: false })];
    case 2: return [tote(0), thing('Desk lamp'), supply('Masking tape', { quantity: 4 }), supply('Glue', { quantity: 1 })];
    case 3: return [];
    case 4: return [bin('Drawers', { organizer: DEFAULT_ROWS, portable: false }), bin('Split tote', { binColor: 'clear', split: { axis: 'across', cuts: [2, 4] } }), bin('Fasteners', { toolbox: { slots: 4 }, binColor: 'yellow' }), bin('Fuses', { grid: { rows: 3, columns: 6 } })];
    default: return Array.from({ length: 9 }, (_, at) => tote(at));
  }
}

interface Rack extends RackView {
  shelf: Thing & { look: Look };
  levels: { level: Thing; things: OnLevel[] }[];
}

/** A shelf from the top down, as the server tells it. */
export function rackOf(frame: Frame, levels: number, on: (tier: number) => OnLevel[] = mixed, name = 'Metal rack'): Rack {
  const { look, portable } = frame;
  const doors = doorsOf(frame, levels);
  const shelf = { ...bin(name, { tier: 0, portable, look, ...(look === 'built-in' && { doors }) }), look };
  shelf.path = [house, garage];
  shelf.parent = garage.id;
  const drawn = Array.from({ length: levels }, (_, index) => {
    const tier = levels - index;
    const level = put(shelf, bin(`Level ${tier}`, { tier, portable }))[0]!;
    const things = on(tier);
    put(level, ...(things as Thing[]));
    shelf.contentCount += things.length - 1;
    return { level, things };
  });
  return { shelf, levels: drawn };
}

/** That shelf as something that stands on a level of another one. */
export const standing = (rack: Rack): OnLevel => Object.assign(rack.shelf, { rack: { shelf: rack.shelf, levels: rack.levels } });

export const FULL = (tier: number) => Array.from({ length: 14 }, (_, at) => bin(NAMES[(tier + at) % NAMES.length]!, { binColor: BIN_COLORS[(tier + at) % BIN_COLORS.length] }));

/** A split bin with its slots, and what is in the first of them. */
export function splitBin(name: string, split: Split, more: Partial<Thing> = {}, filled = true) {
  const whole = put(garage, bin(name, { split, ...more }))[0]!;
  const contents = put(whole, ...slotsOf(split).map(({ position }) => bin(position, { slot: position })));
  const inside = filled ? contents.slice(0, 2).flatMap((slot, at) => put(slot, ...[supply('Wood screws', { quantity: 40 }), thing('Hinges')].slice(at))) : [];
  return { whole, contents, inside };
}

const DRAWERS = ['Resistors', 'Fuses', 'Washers', 'Screws M3', 'Screws M4', 'Heat shrink', 'Jumpers', 'LEDs', 'Springs', 'Batteries'];
/** The organizers by ID, for a dialog that asks for the one that it is about. */
export const organizers = new Map<string, ThingDetail>();
export function organizer(name: string, rows: DrawerRow[], count: number) {
  const whole = put(garage, bin(name, { organizer: rows, portable: false }))[0]!;
  const places = drawerPlaces(rows).flat().slice(0, count);
  const contents = put(whole, ...places.map((place, at) => bin(DRAWERS[at % DRAWERS.length]!, {
    drawer: place, drawerSize: drawerSize(rows, place)!, contentCount: at % 4 === 3 ? 0 : 1,
  })));
  const detail = detailOf(whole, { contents, splitVersion: '1' });
  organizers.set(whole.id, detail);
  return detail;
}

const PARTS: [string, string, number | null][] = [
  ['A1', 'M3 nuts', 40], ['A2', 'M3 washers', 60], ['A3', 'M3 × 8 screws', 35], ['A5', 'Heat shrink tubing', 12], ['B1', 'Crimp ferrules', 90], ['B2', 'Fuses 5 A', 8],
  ['B4', 'Lever connectors', 14], ['B4', 'Splices', 6], ['C1', 'Zip ties', null], ['C6', 'LEDs, warm white', 22],
];
/** A toolbox with a case missing, and what is in the case in its second slot. */
export function toolbox(name: string, binColor?: BinColor) {
  const grid: Grid = { rows: 3, columns: 6, joined: ['A5:A6', 'C1:C2'] };
  const whole = put(garage, bin(name, { toolbox: { slots: 4 }, ...(binColor && { binColor }) }))[0]!;
  const cases = put(whole, ...([['1', 'Case'], ['2', 'Fuses and connectors'], ['4', 'Picture hanging']] as const).map(([drawer, name]) =>
    bin(name, { drawer, drawerSize: CASE_SIZE, grid })));
  Object.assign(cases[0]!, { firstInside: 'Wood screws', contentCount: 11 });
  const top = put(whole, thing('Utility knife'), thing('Tape measure'));
  const inside = put(cases[1]!, ...PARTS.map(([compartment, name, quantity]) => supply(name, { compartment, quantity, level: quantity === null ? 'low' : null })), thing('Tweezers'));
  const box = detailOf(whole, { contents: [...cases, ...top], splitVersion: '1' });
  const open = detailOf(cases[1]!, { contents: inside, splitVersion: '1', nearbyDrawers: cases });
  for (const each of [box, open]) organizers.set(each.thing.id, each);
  return { box, open };
}

export const detailOf = (about: Thing, more: Partial<ThingDetail> = {}): ThingDetail => ({
  now, version: '1', deleteVersion: '1', hasFactoryLogin: false, thing: about, attributes: [], contents: [], files: [], history: [], orders: [], ...more,
});

const event = (id: number, type: HistoryEvent['type'], about: Thing, more: Partial<HistoryEvent> = {}): HistoryEvent =>
  ({ id, at: ago(id / 3), actor: id % 2 ? 'Kim' : 'Robin', type, thing: referTo(about), from: null, to: null, detail: {}, ...more });
export const history = [
  event(1, 'moved', cables, { from: referTo(garage), to: referTo(basement) }),
  event(2, 'stowed', screws, { to: referTo(garage), detail: { add: 40, left: 140 } }),
  event(3, 'picked', beans, { from: referTo(kitchen), detail: { take: 1, left: 9 } }),
  event(4, 'lent', lent, { detail: { loan: { borrower: 'Robin' } } }),
  event(5, 'counted', garage, { detail: { confirmed: 12, found: 1, missed: 1 } }),
  event(6, 'added', drill, { to: referTo(garage) }),
];

const tape: PrinterTarget = {
  id: 1, name: 'Workbench tape', kind: 'signmaker', connection: 'browser', daemonId: null, address: null, port: null, serialNumber: null, dpi: 203,
  media: 'tape', problem: null, battery: null, online: true,
};
const zebra: PrinterTarget = {
  ...tape, id: 2, name: 'Desk Zebra', kind: 'zebra', connection: 'network', daemonId: 1, address: '192.0.2.40', port: 9100, media: '2x1', serialNumber: 'EXAMPLE1',
};
/** One printer for each picture that a label can become. */
export const PRINTERS = { tape, 203: zebra, 300: { ...zebra, id: 3, name: 'Shelf Zebra', address: '192.0.2.41', dpi: 300 as const } };

/** Every state that a printer tells about, each with its own words. */
export const PRINTER_STATES: readonly PrinterTarget[] = [
  tape, zebra,
  { ...zebra, id: 4, name: 'Cart', battery: 15 },
  { ...zebra, id: 5, name: 'Out of labels', problem: 'The printer is out of labels' },
  { ...zebra, id: 6, name: 'No ribbon', problem: 'There is no ribbon' },
  { ...tape, id: 7, name: 'No tape', connection: 'usb', daemonId: 1, problem: 'There is no label tape' },
  { ...tape, id: 8, name: 'Unplugged', connection: 'usb', daemonId: 1, problem: 'The printer is not connected' },
  { ...zebra, id: 9, name: 'Garage Zebra', problem: 'Cannot reach this Zebra' },
  { ...tape, id: 10, name: 'Closed tab', online: false },
  { ...zebra, id: 11, name: 'No station', online: false },
];

const job = (id: number, about: Thing, more: Partial<PrintJob> = {}): PrintJob => ({
  id, printerId: 2, attempt: 1, thing: referTo(about), length: 25, state: 'waiting', isOld: false, problem: null, sentBy: 'Kim', createdAt: ago(0.01),
  computer: null, ...more,
});
export const STUCK = 41;
export const overview: PrintOverview = {
  printers: [...PRINTER_STATES], lastPrinterId: 1, isAdmin: true, computers: [{ name: 'Workbench', problem: null }],
  daemons: [{ id: 1, name: 'Print station', online: true, revoked: false, method: 'paired', lastSeenAt: ago(0) }],
  jobs: [
    job(STUCK, drill, { state: 'failed', problem: 'Out of labels' }),
    job(42, cables, { state: 'unclear', printerId: 1, length: 100, problem: 'The printer stopped answering' }),
    job(43, server, { isOld: true, createdAt: ago(2) }),
    job(44, screws, { state: 'printing', printerId: 1, length: 30, computer: 'Workbench' }),
    job(45, beans),
    job(46, cables, { pole: true, printerId: 1, length: 100 }),
    job(47, cables, { consumable: referTo(screws), printerId: 1, length: 100, state: 'printed' }),
    job(48, manual, { state: 'cancelled' }),
  ],
};
