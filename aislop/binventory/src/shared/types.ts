import type { AttributeEdit, AttributeValue } from './attributes.js';
import type { Grid, Toolbox } from './cases.js';
import type { DrawerRow } from './drawers.js';
import type { Hint } from './hints.js';
import type { GivenRole, Role } from './households.js';
import type { Suggestion } from './suggestions.js';
import type { Loan, LoanTerms } from './loans.js';
import type { Lot } from './lots.js';
import type { ThingOrder } from './orders.js';
import type { RackPhoto, Spot } from './rack-photo.js';
import type { Scan3d } from './scan3d.js';
import type { Split } from './slots.js';

export const PLACE_TYPES = ['location', 'bin'] as const;
export const ITEM_TYPES = ['asset', 'consumable'] as const;
export const THING_TYPES = [...PLACE_TYPES, ...ITEM_TYPES] as const;
/** How a shelf is drawn. */
export const LOOKS = ['steel', 'built-in', 'wire'] as const;
export type Door = { from: number; to: number };
export const BIN_COLORS = ['yellow', 'blue', 'red', 'green', 'black', 'stone', 'clear', 'brown', 'white', 'gray', 'orange'] as const;
export type BinColor = (typeof BIN_COLORS)[number];
export const LEVELS = ['plenty', 'low', 'out'] as const;
export const GONE_STATES = ['sold', 'given_away', 'thrown_out'] as const;
export const STATES = ['stored', 'in_use', 'for_sale', ...GONE_STATES] as const;
export const FILE_KINDS = ['photo', 'receipt'] as const;
export const LISTS = ['low', 'missing', 'to_scan', 'dates', 'for_sale', 'in_use', 'unplaced', 'gone'] as const;
export const EVENT_TYPES = [
  'added',
  'edited',
  'attached',
  'queued',
  'attribute',
  'bin_color',
  'stowed',
  'restocked',
  'picked',
  'lent',
  'returned',
  'loan_undone',
  'discarded',
  'restored',
  'moved',
  'counted',
  'found',
  'missed',
  'liquidated',
  'removed',
] as const;

export type ThingType = (typeof THING_TYPES)[number];
export type Look = (typeof LOOKS)[number];
export type Level = (typeof LEVELS)[number];
export type State = (typeof STATES)[number];
export type FileKind = (typeof FILE_KINDS)[number];
export type List = (typeof LISTS)[number];
export type EventType = (typeof EVENT_TYPES)[number];
export type Sighting = 'seen' | 'unverified' | 'lost';

export const isPlaceType = (type: ThingType) => type === 'location' || type === 'bin';
/** A shelf is a bin that holds nothing but its tiers, and each tier is a bin of its own. */
export const isShelf = ({ tier }: Pick<PathNode, 'tier'>) => tier === 0;
export const isTier = ({ tier }: Pick<PathNode, 'tier'>) => (tier ?? 0) > 0;
export const isPart = (thing: Pick<PathNode, 'tier' | 'slot'>) => isTier(thing) || Boolean(thing.slot);
export const isBin = ({ type, tier, slot }: Pick<PathNode, 'type' | 'tier' | 'slot'>) => type === 'bin' && tier === null && !slot;
export const isGone = (state: State) => (GONE_STATES as readonly State[]).includes(state);

/** A supply or a food with none left. It is in no place any more, and its parent is the last one that it was in. */
export const isUsedUp = ({ type, state, quantity, level, loan }: Pick<Thing, 'type' | 'state' | 'quantity' | 'level' | 'loan'>) =>
  type === 'consumable' && !loan && !isGone(state) && (quantity === 0 || level === 'out');

export function sightingOf(misses: number): Sighting {
  if (misses === 0) return 'seen';
  return misses === 1 ? 'unverified' : 'lost';
}

export interface PathNode {
  /** The long random ID. Everything that refers to a thing uses it. */
  id: string;
  /** What people see, scan and type: a prefix for the kind and the start of the ID. It is not stored. */
  code: string;
  type: ThingType;
  name: string;
  elevation: string;
  portable: boolean;
  sighting: Sighting;
  /** 0 for a shelf, 1 and up for its tiers, counted from the lowest, and null for everything else. */
  tier: number | null;
  levelCount?: number;
  look?: Look | null;
  doors?: Door[];
  binColor?: BinColor;
  binLook?: 'ammo';
  slot?: string;
  split?: Split;
  organizer?: DrawerRow[];
  toolbox?: Toolbox;
  /** Where it is in the organizer or toolbox around it, such as B2, or 3 for the third case from the top. */
  drawer?: string;
  /** Only a case has one. */
  grid?: Grid;
  /** Where it lies in the case around it, such as B4. */
  compartment?: string;
  firstDate?: Lot;
}

/** What an asset is one of. Many assets can share it. */
export interface Product {
  id: number;
  vendor: string;
  name: string;
  model: string;
  partNumbers: string[];
}

export type CountedProduct = Product & { things: number; version?: string; closeMatch?: string };

export type ProductDetail = CountedProduct & {
  /** How many of its things have which name, for the names that follow the type. An older server leaves it out. */
  named?: { name: string; things: number }[];
  /** Of one of its things. */
  photo?: FileInfo;
  scan?: Scan3d;
  canAddScan?: true;
};

export interface ThingNote {
  id: number;
  text: string;
  critical: boolean;
  ai: boolean;
  model?: string | undefined;
}

export interface HouseholdTag {
  id: string;
  name: string;
  count: number;
}

export interface Thing extends PathNode {
  hideWhenEmpty?: boolean;
  hidden?: boolean;
  hasHiddenContents?: boolean;
  tags?: string[];
  rackMark?: Pick<Spot, 'left' | 'width' | 'stack'>;
  closeMatch?: string;
  drawerSize?: string;
  firstInside?: string;
  loan?: Loan;
  description: string;
  notes?: ThingNote[];
  /** The running number from before the IDs, such as BIN-008. It still finds the thing. */
  oldCode: string | null;
  parent: string | null;
  path: PathNode[];
  state: State;
  lastSeenAt: number;
  lastCountedAt: number | null;
  /** For a shelf, everything that stands on its tiers. */
  contentCount: number;
  countableCount: number;
  /** Always true for a location or bin and never for a consumable. For an asset, someone has to turn it on. */
  holdsThings: boolean;
  /** Only a shelf has one. */
  look: Look | null;
  product: Product | null;
  oneOffKind?: string;
  food?: boolean;
  lots?: Lot[];
  directDates?: { code: string; date: string }[];
  serialNumber: string;
  /** Someone said that the serial number cannot be found out. Without that, an empty one was never filled in. */
  serialUnknown: boolean;
  /** Other numbers that belong to this unit only, such as a MAC address. */
  identifiers: string[];
  assetTag: string;
  barcode: string;
  purchaseDate: string | null;
  /** In the smallest unit of the currency, such as cents. */
  priceCents: number | null;
  currency: string;
  seller: string;
  quantity: number | null;
  estimate?: string;
  level: Level | null;
  soldPriceCents: number | null;
  soldCurrency: string;
  disposedOn: string | null;
  createdAt: number;
}

export interface FileInfo {
  id: string;
  kind: FileKind;
  name: string;
  contentType: string;
  size: number;
}

export interface EventDetail {
  changes?: { field: string; before: string; after: string }[];
  viaType?: boolean;
  hiddenFields?: string[];
  noteChange?: 'added' | 'edited' | 'removed' | 'undone';
  tagChange?: { added: string[]; removed: string[]; undone?: boolean; household?: boolean };
  tagBatch?: string;
  previousNote?: { index: number; note: ThingNote };
  fromDrawer?: string;
  toDrawer?: string;
  fromCompartment?: string;
  toCompartment?: string;
  traded?: string;
  organizer?: DrawerRow[] | null;
  toolbox?: Toolbox | null;
  grid?: Grid | null;
  loan?: LoanTerms;
  /** It was inside what the loan is about. The history of everything leaves it out. */
  along?: true;
  remaining?: number;
  writtenOff?: number;
  lot?: Lot;
  lotLeft?: number;
  lots?: Lot[];
  place?: string;
  attribute?: AttributeEdit & Pick<AttributeValue, 'name' | 'type'>;
  binColor?: BinColor | null;
  previousBinColor?: BinColor;
  previousQuantity?: number;
  /** What a typed count replaced, if that was not exact. */
  previousEstimate?: string;
  /** How many were in the lot that was counted. */
  previousLot?: number;
  correctionUndone?: true;
  add?: number;
  take?: number;
  left?: number;
  estimate?: string;
  level?: Level;
  state?: State;
  priceCents?: number;
  /** Missing on events from before there was a choice, which are all in US dollars. */
  currency?: string;
  sighting?: Sighting;
  confirmed?: number;
  found?: number;
  missed?: number;
  /** A tier that a shelf got or lost later. */
  tier?: number;
  before?: Pick<Thing, 'sighting' | 'lastSeenAt' | 'drawerSize'> &
    Partial<Pick<Thing, 'state' | 'soldPriceCents' | 'soldCurrency' | 'disposedOn'>>;
  /** What there was before the last of it went, for putting it back. */
  used?: Pick<Thing, 'quantity' | 'estimate' | 'level' | 'lots' | 'sighting'>;
  /** The same for a count that left some, with when it was last seen after that. */
  was?: NonNullable<EventDetail['used']> & { at: number };
  /** How it was while there was none, for taking back the lots that were stowed at once. */
  out?: Pick<Thing, 'parent' | 'quantity' | 'level' | 'food' | 'lots' | 'sighting'>;
}

export interface Reference {
  id: string;
  code: string;
  name: string;
}

export interface HistoryEvent {
  id: number;
  at: number;
  actor: string;
  actorId?: number;
  type: EventType;
  thing: Reference;
  from: Reference | null;
  to: Reference | null;
  detail: EventDetail;
}

export interface SubjectEvent {
  id: number;
  at: number;
  actor: string;
  subject: 'order' | 'type';
  subjectId: number;
  title: string;
  deleted: boolean;
  exists: boolean;
  changes?: EventDetail['changes'];
}

export type ActivityEvent = HistoryEvent | SubjectEvent;

export interface Account {
  name: string;
  /** With the names of the assistants that end with each. */
  logins: { id: number; provider: string; /** The only one that it opens. */ space?: string; email: string; createdAt: number; lastUsedAt: number; assistants: string[] }[];
  approved: { provider: string; email: string }[];
  providers: { id: string; name: string; space?: string }[];
}

/** Limited is who came in through a space's own provider. */
export type OwnAccount = Account & { currentLogin: number; admin: boolean; limited: boolean };

export interface Household {
  country: string;
  name: string;
  role: Role;
  /** Restricted is a member who is no writer. */
  people: { id: number; name: string; admin: boolean; restricted?: true; emails: string[] }[];
  invites: { id: number; expiresAt: number }[];
}

export interface NewInvite {
  id: number;
  code: string;
  link: string;
}

export interface HouseholdInvite {
  id: number;
  code: string | null;
  link: string | null;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  status: 'open' | 'used' | 'expired' | 'canceled';
  /** What it makes somebody. Missing for one that starts a space. */
  role?: GivenRole;
  usedBy: string | null;
}

export interface InvalidCodes {
  codes: { id: number; code: string; attempts: number; overLimit: number; firstAt: number; lastAt: number }[];
  next: string | null;
}

export interface Session {
  households?: import('./households.js').Membership[];
  name: string;
  publicUrl: string;
}

export interface Overview {
  hiddenBins?: Thing[];
  suggestions?: number;
  empty?: boolean;
  loans?: number;
  dates?: { past: number; soon: number };
  returns?: { orders: number; first: string };
  places: Thing[];
  lists: Record<List, number>;
  /** Only in the answer for Home, where `places` has no more than the next ones to count. An older server sends them all. */
  home?: { toCount: number; hasPlaces: boolean };
}

/** What a drawing shows of something that stands on a shelf. */
export type Standing = PathNode & Pick<Thing, 'state' | 'contentCount' | 'directDates'>;

/** Something on a level. A shelf there comes with its own levels, so that it can be drawn too. An older server leaves them out. */
export type OnLevel = Standing & { rack?: RackView; spot?: Spot };

/** A shelf as it stands there, with the highest level first. */
export interface RackView {
  photos?: RackPhoto[];
  shelf: Standing & { look: Look };
  levels: { level: Standing; things: OnLevel[] }[];
}

export interface ManualLinks {
  manuals?: Thing[];
  typeManuals?: Thing[];
  forThings?: Thing[];
  forTypes?: Product[];
}

export interface ThingDetail extends ManualLinks {
  reservedDrawers?: string[];
  reservedNearby?: string[];
  suggestions?: Suggestion[];
  /** Of its type. */
  scan?: Scan3d;
  lendVersion?: string;
  now: number;
  version: string;
  deleteVersion: string;
  hasFactoryLogin: boolean;
  thing: Thing;
  hint?: Hint | null;
  attributes: AttributeValue[];
  contents: Thing[];
  slotContents?: Thing[];
  nearbyDrawers?: Standing[];
  splitVersion?: string;
  files: FileInfo[];
  history: HistoryEvent[];
  historyTotal?: number;
  orders: ThingOrder[];
  /** This shelf, the shelves in this place, or the shelf to walk to for this. An older server leaves it out. */
  racks?: RackView[];
  /** Whether a location, a bin, a shelf or a level is in it, at any depth. */
  hasPlaces?: boolean;
}

export interface CountResult {
  confirmed: number;
  found: (Reference & { from: string | null })[];
  missed: (Reference & { sighting: Sighting })[];
}
