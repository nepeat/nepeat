import { asin, pieceLabel } from '../shared/amazon.js';
import { amountError, parseAmount, printAmount } from '../shared/amount.js';
import { isProductCode } from '../shared/label-rules.js';
import { totalOf, type Lot } from '../shared/lots.js';
import { DEFAULT_CURRENCY, moneyText } from '../shared/money.js';
import { fromBottom, OFFERS, readOpening, type Offer } from '../shared/tree.js';
import type { Split } from '../shared/slots.js';
import { MAX_TIERS, type ThingInput, type ThingPatch } from '../shared/inputs.js';
import { isFactoryField } from '../shared/labels.js';
import { isDefaultName } from '../shared/names.js';
import type { BinColor, Door, Level, Look, Product, Thing } from '../shared/types.js';
import { isBin, isShelf, isTier } from '../shared/types.js';
import { DEFAULT_LAYOUTS, type BinLayout } from './layouts.js';
import { DEFAULT_GRID, type Grid } from '../shared/cases.js';
import { hasAttributeDraft } from './attributes.js';
import { parsePrice } from './format.js';
import { fillIn } from './hooks.js';
import type { ConfirmField, Proposal, TakenPhoto } from './label-photos.js';
import { readUbiquiti, serialToStore } from '../shared/units.js';
import { decideLine, linesOf } from './lines.js';
import { fillPackage, newLot, packageValue } from './lot-fields.js';
import type { NoteDraft } from './notes.js';
import { typeOf, typeToSave } from './product-fields.js';

export interface Draft {
  version?: string;
  note?: NoteDraft | undefined;
  tags?: string[];
  originalTags?: string[];
  offer: Offer;
  oneOffKind: string;
  name: string;
  /** Someone typed the name of a saved thing, so it does not follow when the thing gets another type. */
  isNameTyped: boolean;
  /** The name that was confirmed from a photo. It is about the type of an asset, and about anything else itself. */
  readName: string;
  description: string;
  elevation: string;
  holdsThings: boolean;
  /** A known type, or null when the four fields below describe a new one. */
  product: Product | null;
  typeName: string;
  vendor: string;
  model: string;
  partNumbers: string;
  serialNumber: string;
  /** What is typed as the number stays in the draft, but is not saved. */
  serialUnknown: boolean;
  identifiers: string;
  assetTag: string;
  barcode: string;
  purchaseDate: string;
  price: string;
  currency: string;
  seller: string;
  quantity: string;
  level: Level;
  trackLots: boolean;
  lots: Lot[] | null;
  look: Look;
  doors: Door[] | null;
  locations?: Pick<Thing, 'name' | 'code'>[];
  /** How many levels a shelf has. */
  tiers: number;
  binColor: BinColor | null;
  binLook: 'ammo' | null;
  hideWhenEmpty: boolean;
  split: Split | null;
  /** The places in a new organizer, toolbox or case. */
  layout: BinLayout | null;
  /** The compartments in each case of a new toolbox, and what the cases are called. */
  caseGrid: Grid | null;
  caseNames: string[] | null;
  /** How many shelves like this one are added at once. */
  shelves: number;
}

export const EMPTY: Omit<Draft, 'offer'> = {
  oneOffKind: '',
  name: '',
  isNameTyped: false,
  readName: '',
  description: '',
  elevation: '',
  holdsThings: false,
  product: null,
  typeName: '',
  vendor: '',
  model: '',
  partNumbers: '',
  serialNumber: '',
  serialUnknown: false,
  identifiers: '',
  assetTag: '',
  barcode: '',
  purchaseDate: '',
  price: '',
  currency: DEFAULT_CURRENCY,
  seller: '',
  quantity: '',
  level: 'plenty',
  trackLots: false,
  lots: null,
  look: 'steel',
  doors: null,
  tiers: 4,
  binColor: null,
  binLook: null,
  hideWhenEmpty: false,
  split: null,
  layout: null,
  caseGrid: null,
  caseNames: null,
  shelves: 1,
};

export const readDraft = (initial: Draft, kept: Draft): Draft => ({
  ...fillIn(initial, kept),
  offer: readOpening(kept.offer)?.offer ?? initial.offer,
});

export const isFilledIn = (draft: Draft, preset: Product | null = null) =>
  !!draft.tags?.length || Object.entries(EMPTY).some(([key, empty]) => key !== 'oneOffKind' && draft[key as keyof Draft] !== (key === 'product' ? preset : empty));

export function trackLots(draft: Draft, enabled: boolean): Draft {
  const amount = parseAmount(draft.quantity);
  if (!enabled) return { ...draft, trackLots: false, quantity: amount?.estimate ?? String(totalOf(draft.lots ?? [])) };
  const quantity = amount?.quantity;
  const lots = draft.lots && totalOf(draft.lots) === quantity
    ? draft.lots
    : [newLot(draft.offer === 'food', quantity ?? (draft.level === 'out' ? 0 : 1))];
  return { ...draft, trackLots: true, lots };
}

export function withOffer(draft: Omit<Draft, 'offer'>, offer: Offer): Draft {
  const next = { ...draft, offer };
  return offer === 'food' && !draft.trackLots ? trackLots(next, true) : next;
}

export function editableLots(draft: Draft) {
  if (!draft.trackLots || OFFERS[draft.offer].type !== 'consumable') return null;
  return draft.lots?.length ? draft.lots : [newLot(draft.offer === 'food', 0)];
}

/** What a confirmed value would replace. Null when a type is chosen, because then the form does not ask for its details. */
export function contentOf(draft: Draft, field: ConfirmField): string | null {
  if (isFactoryField(field)) return null;
  const isAsset = draft.offer === 'asset';
  const lot = editableLots(draft)?.[0];
  switch (field) {
    case 'lotNumber':
    case 'packageDate':
      return lot ? packageValue(lot, field) : null;
    case 'quantity':
      return lot ? String(lot.quantity) : draft.quantity;
    case 'product':
    case 'kind':
      return '';
    case 'partNumber':
      return draft.partNumbers;
    case 'identifier':
      return draft.identifiers;
    case 'serialNumber':
      return draft.serialUnknown ? '' : draft.serialNumber;
    case 'name':
      if (draft.offer === 'one-off') return draft.name;
      if (!isAsset) return draft.readName;
      return draft.product ? null : draft.typeName;
    case 'vendor':
    case 'model':
      return draft.product ? null : draft[field];
    default:
      return draft[field];
  }
}

/** Puts a confirmed value into the form. If it is still there, it can be taken out again, and what it replaced comes back. */
export function applyProposal(draft: Draft, { field, value, product, before = '', previousProduct, unknownSerial }: Proposal, isWanted: boolean): Draft {
  if (isFactoryField(field)) return draft;
  const lots = editableLots(draft);
  if (field === 'lotNumber' || field === 'packageDate' || (field === 'quantity' && lots)) {
    if (!lots || (!isWanted && contentOf(draft, field) !== value)) return draft;
    const text = isWanted ? value : before;
    const lot = field === 'quantity'
      ? { ...lots[0]!, quantity: parseAmount(text)?.quantity ?? lots[0]!.quantity }
      : fillPackage(lots[0]!, field, text, draft.offer === 'food');
    return { ...draft, lots: [lot, ...lots.slice(1)] };
  }
  switch (field) {
    case 'product':
      if (!isWanted && draft.product?.id !== product?.id) return draft;
      return { ...draft, product: isWanted ? product! : previousProduct ?? null };
    case 'kind':
      return withOffer(draft, isWanted ? 'consumable' : 'asset');
    case 'partNumber':
    case 'identifier': {
      const key = field === 'partNumber' ? 'partNumbers' : 'identifiers';
      return { ...draft, [key]: decideLine(draft[key], value, before, isWanted) };
    }
    case 'name':
      if (draft.offer === 'one-off') {
        return isWanted || draft.name === value ? { ...draft, name: isWanted ? value : before, readName: '' } : draft;
      }
      if (isWanted) return { ...draft, readName: value, typeName: value };
      return {
        ...draft,
        readName: draft.readName === value ? '' : draft.readName,
        typeName: draft.typeName === value ? before : draft.typeName,
      };
    case 'serialNumber':
      if (isWanted) return { ...draft, serialNumber: value, serialUnknown: false };
      if (draft.serialNumber !== value || draft.serialUnknown) return draft;
      return { ...draft, serialNumber: unknownSerial ?? before, serialUnknown: unknownSerial !== undefined };
    default:
      return isWanted || draft[field] === value ? { ...draft, [field]: isWanted ? value : before } : draft;
  }
}

export function assignScan(code: string, { identifiers, partNumbers, product: chosen, vendor }: Pick<Draft, 'identifiers' | 'partNumbers' | 'product' | 'vendor'>) {
  const tag = readUbiquiti(code);
  if (tag) return { serialNumber: tag.serialNumber, ...(!chosen && !vendor.trim() && { vendor: 'Ubiquiti' }) };
  const label = pieceLabel(code);
  const product = label?.gtin ?? (isProductCode(code) ? asin(code) ?? code : null);
  if (!label && !product) return null;
  return {
    serialNumber: '',
    identifiers: label ? decideLine(identifiers, label.identifier, '', true) : identifiers,
    partNumbers: product ? decideLine(partNumbers, product, '', true) : partNumbers,
  };
}

export const divide = (levels: number, count: number) => Array.from({ length: count }, (_, i) => ({
  from: Math.floor(levels * i / count) + 1,
  to: Math.floor(levels * (i + 1) / count),
}));

export const doorsOf = ({ tiers, doors }: Draft) => doors ?? divide(tiers, Math.min(2, tiers));

/** Empty when the name comes from the type. */
export function nameOf(draft: Draft, saved?: Thing): string {
  const { offer, name, readName, isNameTyped } = draft;
  if (offer !== 'asset') return name || readName;
  const type = typeOf(draft);
  const isRetyped = saved && type && !('id' in type && type.id === saved.product?.id);
  return isRetyped && !isNameTyped && isDefaultName(saved) ? '' : name;
}

export const chosenLayout = ({ layout }: Draft): BinLayout => layout ?? { organizer: DEFAULT_LAYOUTS.organizer };

/** The names of the cases of a new toolbox, from the top down. */
export const caseNames = ({ caseNames: names }: Draft, slots: number) => Array.from({ length: slots }, (_, index) => names?.[index]?.trim() ?? '');

function placesOf(draft: Draft): Pick<ThingInput, 'organizer' | 'toolbox' | 'grid'> {
  const { toolbox, ...layout } = chosenLayout(draft);
  if (!toolbox) return layout;
  return { toolbox: { ...toolbox, grid: draft.caseGrid ?? DEFAULT_GRID, cases: caseNames(draft, toolbox.slots).map((name) => ({ name })) } };
}

export function toPatch(draft: Draft, portable: boolean, saved?: Thing): NamedPatch {
  const { type } = OFFERS[draft.offer];
  const oneOff = draft.offer === 'one-off';
  const shared = {
    type, name: nameOf(draft, saved), description: draft.description, version: draft.version,
    ...(oneOff ? { oneOffKind: draft.oneOffKind } : saved?.oneOffKind && { oneOffKind: null }),
  };
  if (draft.offer === 'shelf') return {
    ...shared, portable, look: draft.look, shelves: draft.shelves,
    ...(draft.locations ? { levels: draft.locations.map(({ code }) => code) } : { tiers: draft.tiers }),
    ...(draft.look === 'built-in' && { doors: doorsOf(draft) }),
  };
  if (type === 'location' || type === 'bin') {
    return {
      ...shared, elevation: draft.elevation, portable,
      ...(type === 'bin' && (!saved || isBin(saved)) && draft.binColor !== (saved?.binColor ?? null) && { binColor: draft.binColor }),
      ...(draft.offer === 'bin' && draft.binLook !== (saved?.binLook ?? null) && { binLook: draft.binLook }),
      ...(draft.offer === 'bin' && draft.hideWhenEmpty !== Boolean(saved?.hideWhenEmpty) && { hideWhenEmpty: draft.hideWhenEmpty }),
      ...(!saved && draft.offer === 'bin' && draft.split && { split: draft.split }),
      ...(!saved && draft.offer === 'organizer' && placesOf(draft)),
    };
  }
  if (type === 'consumable') {
    const supply = { ...shared, barcode: draft.barcode };
    const { lots } = draft;
    if (draft.trackLots && lots) return { ...supply, food: draft.offer === 'food', lots, quantity: totalOf(lots), level: null };
    const amount = parseAmount(draft.quantity);
    if (!amount) throw new Error(amountError);
    return { ...supply, ...amount, level: amount.quantity === null ? draft.level : null, ...(lots && { food: false, lots: null }) };
  }
  return {
    ...shared,
    ...(saved?.lots && { food: false, lots: null }),
    elevation: draft.elevation,
    holdsThings: draft.holdsThings,
    ...(!oneOff && { product: typeToSave(draft), identifiers: linesOf(draft.identifiers), serialNumber: serialToStore(draft) }),
    assetTag: draft.assetTag,
    purchaseDate: draft.purchaseDate || null,
    priceCents: parsePrice(draft.price, draft.currency),
    currency: draft.currency,
    seller: draft.seller,
  };
}

/** `shelves` is there only for a shelf, and says how many to add. */
export type NamedPatch = ThingPatch & { name: string; shelves?: number; split?: Split; notes?: NoteDraft[] } & Pick<ThingInput, 'organizer' | 'toolbox' | 'grid' | 'tags'>;

export const isWorthKeeping = (values: ReadonlyMap<string, unknown>) => {
  const draft = values.get('thing') as Draft | undefined;
  const photos = (values.get('photos') ?? []) as TakenPhoto[];
  const preset = values.get('preset') as Product | undefined;
  return values.get('addRequest') != null || photos.length > 0 || hasAttributeDraft(values) || !!draft?.note || (draft !== undefined && isFilledIn(draft, preset));
};

export function toDraft(thing: Thing, contents: Thing[]): Draft {
  const offer: Offer = isShelf(thing) ? 'shelf' : thing.oneOffKind ? 'one-off' : thing.food ? 'food' : thing.type;
  const convertible = thing.type === 'location' && contents.length > 0 && contents.length <= MAX_TIERS && contents.every((child) => child.type === 'location');
  return {
    offer,
    oneOffKind: thing.oneOffKind ?? '',
    name: thing.name,
    isNameTyped: false,
    readName: '',
    description: thing.description,
    elevation: thing.elevation,
    holdsThings: thing.holdsThings,
    product: thing.product,
    typeName: '',
    vendor: '',
    model: '',
    partNumbers: '',
    serialNumber: thing.serialNumber,
    serialUnknown: thing.serialUnknown,
    identifiers: thing.identifiers.join('\n'),
    assetTag: thing.assetTag,
    barcode: thing.barcode,
    purchaseDate: thing.purchaseDate ?? '',
    price: moneyText(thing.priceCents, thing.currency),
    currency: thing.currency,
    seller: thing.seller,
    quantity: printAmount(thing),
    level: thing.level ?? 'plenty',
    trackLots: !!thing.lots,
    lots: thing.lots ?? null,
    look: thing.look ?? (convertible ? 'built-in' : 'steel'),
    doors: thing.doors ?? null,
    tiers: convertible ? contents.length : Math.max(1, contents.filter(isTier).length),
    ...(convertible && { locations: fromBottom(contents).map(({ code, name }) => ({ code, name })) }),
    binColor: thing.binColor ?? null,
    binLook: thing.binLook ?? null,
    hideWhenEmpty: Boolean(thing.hideWhenEmpty),
    split: null,
    layout: null,
    caseGrid: null,
    caseNames: null,
    shelves: 1,
  };
}
