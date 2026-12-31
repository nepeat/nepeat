import type { ComponentChildren } from 'preact';
import { asin, clearAsin, pieceLabel } from '../../shared/amazon.js';
import { amountError, parseAmount, printAmount } from '../../shared/amount.js';
import { AmountField } from '../amount-field.js';
import { isProductCode } from '../../shared/label-rules.js';
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { knownKind, MAX_KIND, STARTER_KINDS } from '../../shared/kinds.js';
import type { AttributeValue } from '../../shared/attributes.js';
import { pairingName } from '../../shared/pairing.js';
import { PACKAGE_FIELDS } from '../../shared/label-values.js';
import { totalOf, type Lot } from '../../shared/lots.js';
import { DEFAULT_CURRENCY, moneyText } from '../../shared/money.js';
import { confirmedMove, destinationProblem, holderProblem, movedSince, moveQuestion } from '../../shared/move.js';
import { fromBottom, offeredTypes, OFFERS, readOpening, type Offer } from '../../shared/tree.js';
import type { Split } from '../../shared/slots.js';
import { MAX_SHELVES, MAX_TIERS, type ThingInput, type ThingPatch } from '../../shared/inputs.js';
import { isFactoryField } from '../../shared/labels.js';
import { defaultName, isDefaultName, MAX_NAME, numberedNames, plainText, tagged } from '../../shared/names.js';
import type { BinColor, Door, Level, Look, Product, Thing, ThingDetail } from '../../shared/types.js';
import { BIN_COLORS, isBin, isPart, isShelf, isTier, LEVELS, LOOKS } from '../../shared/types.js';
import { Icon } from '../icons.js';
import { SplitPicker } from '../slots.js';
import { BinLook, DEFAULT_LAYOUTS, LayoutPicker, NewCases, type BinLayout } from '../layouts.js';
import { DEFAULT_GRID, type Grid } from '../../shared/cases.js';
import { api, Conflict, PairingWarning } from '../api.js';
import { mergeAttributes, mergeEdit, publicAttributes } from '../edit-changes.js';
import { hasAttributeDraft, useAttributes, type DraftAttribute } from '../attributes.js';
import { ConfirmButton } from '../confirm-button.js';
import { CurrencySelect } from '../currency.js';
import { ask, Dialog, useContent } from '../dialog.js';
import { useFactoryFields } from '../factory-login.js';
import { HolderNotice, isTouch, ThingPicker } from '../finder.js';
import { parsePrice } from '../format.js';
import { fillIn, useAction, useDraft, useRepeatedSave } from '../hooks.js';
import { useOnce } from '../server.js';
import { rememberLabel } from '../label-follow-up.js';
import { keepPhotos, useLabelPhotos, type ConfirmField, type Proposal, type TakenPhoto } from '../label-photos.js';
import type { ConfirmedLabel } from '../../shared/label-values.js';
import { cleanUnitNumber, isUnitNumberOf, readSerial, readSerialIn, readUbiquiti, serialToStore } from '../../shared/units.js';
import { decideLine, linesOf } from '../lines.js';
import { Lookup } from '../lookup.js';
import { fillPackage, LotEditor, newLot, packageValue } from '../lot-fields.js';
import { ThingManuals } from '../manuals.js';
import { MoveQuestion } from '../move-question.js';
import { NameField } from '../name-field.js';
import { completeNote, NewNote, noteOf, type NoteDraft } from '../notes.js';
import { cleanScannerCode } from '../scanning/codes.js';
import { useLabelOption } from '../printing/label-option.js';
import { ProductFields, typeOf, typeToSave } from '../product-fields.js';
import { doorName, RackSketch } from '../rack.js';
import { navigate, useBeforeLeaving } from '../router.js';
import { stowAgain, usedUpTwin } from '../stow-again.js';
import { sayMoved, sayStowed } from '../used-up.js';
import { tagPatch, TagPicker } from '../tags.js';
import { SCANNER_GAP } from '../wide/keys.js';
import { Choice, DateInput, Field, isPlace, Name, Notice, PendingPage, Problem, Section, Stepper, tick, useTitle, Whereabouts } from '../ui.js';
import { forgetUnfinished, Kept, openUnfinished, useKeptDraft } from '../unfinished.js';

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

const EMPTY: Omit<Draft, 'offer'> = {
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

const readDraft = (initial: Draft, kept: Draft): Draft => ({
  ...fillIn(initial, kept),
  offer: readOpening(kept.offer)?.offer ?? initial.offer,
});

const isFilledIn = (draft: Draft, preset: Product | null = null) =>
  !!draft.tags?.length || Object.entries(EMPTY).some(([key, empty]) => key !== 'oneOffKind' && draft[key as keyof Draft] !== (key === 'product' ? preset : empty));

const OFFER_NAMES: Record<Offer, string> = {
  location: 'Location',
  shelf: 'Shelf',
  organizer: 'Organizer',
  bin: 'Bin',
  asset: 'Asset',
  'one-off': 'One-off',
  consumable: 'Consumable',
  food: 'Food',
};

const LOOK_NAMES: Record<Look, string> = { steel: 'Steel rack', wire: 'Wire shelf', 'built-in': 'Built-in' };

const isPlaceOffer = (offer: Offer) => isPlace(OFFERS[offer]);

const DESCRIPTION: readonly ConfirmField[] = ['name', 'description', 'kind'];
const TRACKED: readonly ConfirmField[] = ['name', 'description', 'barcode', 'quantity', ...PACKAGE_FIELDS];
const CONFIRMED: Partial<Record<Draft['offer'], readonly ConfirmField[]>> = {
  'one-off': ['name', 'description', 'assetTag', 'seller', 'purchaseDate', 'price'],
  asset: [...DESCRIPTION, 'product', 'serialNumber', 'assetTag', 'partNumber', 'vendor', 'model', 'identifier', 'seller', 'purchaseDate', 'price'],
  consumable: [...DESCRIPTION, 'barcode', 'quantity'],
};

function trackLots(draft: Draft, enabled: boolean): Draft {
  const amount = parseAmount(draft.quantity);
  if (!enabled) return { ...draft, trackLots: false, quantity: amount?.estimate ?? String(totalOf(draft.lots ?? [])) };
  const quantity = amount?.quantity;
  const lots = draft.lots && totalOf(draft.lots) === quantity
    ? draft.lots
    : [newLot(draft.offer === 'food', quantity ?? (draft.level === 'out' ? 0 : 1))];
  return { ...draft, trackLots: true, lots };
}

function withOffer(draft: Omit<Draft, 'offer'>, offer: Offer): Draft {
  const next = { ...draft, offer };
  return offer === 'food' && !draft.trackLots ? trackLots(next, true) : next;
}

function editableLots(draft: Draft) {
  if (!draft.trackLots || OFFERS[draft.offer].type !== 'consumable') return null;
  return draft.lots?.length ? draft.lots : [newLot(draft.offer === 'food', 0)];
}

/** What a confirmed value would replace. Null when a type is chosen, because then the form does not ask for its details. */
function contentOf(draft: Draft, field: ConfirmField): string | null {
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
function applyProposal(draft: Draft, { field, value, product, before = '', previousProduct, unknownSerial }: Proposal, isWanted: boolean): Draft {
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

/** Empty when the name comes from the type. */
function nameOf(draft: Draft, saved?: Thing): string {
  const { offer, name, readName, isNameTyped } = draft;
  if (offer !== 'asset') return name || readName;
  const type = typeOf(draft);
  const isRetyped = saved && type && !('id' in type && type.id === saved.product?.id);
  return isRetyped && !isNameTyped && isDefaultName(saved) ? '' : name;
}

const chosenLayout = ({ layout }: Draft): BinLayout => layout ?? { organizer: DEFAULT_LAYOUTS.organizer };

/** The names of the cases of a new toolbox, from the top down. */
const caseNames = ({ caseNames: names }: Draft, slots: number) => Array.from({ length: slots }, (_, index) => names?.[index]?.trim() ?? '');

function placesOf(draft: Draft): Pick<ThingInput, 'organizer' | 'toolbox' | 'grid'> {
  const { toolbox, ...layout } = chosenLayout(draft);
  if (!toolbox) return layout;
  return { toolbox: { ...toolbox, grid: draft.caseGrid ?? DEFAULT_GRID, cases: caseNames(draft, toolbox.slots).map((name) => ({ name })) } };
}

function toPatch(draft: Draft, portable: boolean, saved?: Thing): NamedPatch {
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
type NamedPatch = ThingPatch & { name: string; shelves?: number; split?: Split; notes?: NoteDraft[] } & Pick<ThingInput, 'organizer' | 'toolbox' | 'grid' | 'tags'>;

interface FormProps {
  parent?: Thing | null;
  /** The thing that is edited. */
  saved?: Thing;
  onLatest?: (data: ThingDetail) => void;
  hasFactoryLogin?: boolean;
  attributes?: AttributeValue[];
  initial: Draft;
  offers: readonly Offer[];
  /** Null leaves it to what kind of thing it is, until someone answers. */
  portable?: boolean | null;
  /** Something is inside, so it cannot stop holding things. */
  isHolding?: boolean;
  submit: string;
  /** Offers to print the label. */
  isNew?: boolean;
  last?: Thing | undefined;
  nextFields?: DraftAttribute[];
  /** `print` is there when the labels of what was added are wanted. */
  onSave: (
    patch: NamedPatch,
    photos: TakenPhoto[],
    label: ConfirmedLabel,
    repeat: DraftAttribute[] | undefined,
    print?: (added: readonly Thing[]) => void,
    confirmAdd?: () => boolean,
  ) => Promise<unknown>;
  /** More buttons next to the one that saves. */
  children?: ComponentChildren;
}

const divide = (levels: number, count: number) => Array.from({ length: count }, (_, i) => ({
  from: Math.floor(levels * i / count) + 1,
  to: Math.floor(levels * (i + 1) / count),
}));

const doorsOf = ({ tiers, doors }: Draft) => doors ?? divide(tiers, Math.min(2, tiers));

const doorLine = 'flex items-center justify-between gap-2';
const doorSelect = 'w-[5.5rem] min-w-0';

function DoorFields({ levels, doors, change }: { levels: number; doors: Door[]; change: (doors: Door[]) => void }) {
  const numbers = Array.from({ length: levels }, (_, i) => i + 1);
  return (
    <div class="mt-4 grid gap-2">
      <label class={`${doorLine} font-semibold`}>
        Doors
        <select class={doorSelect} value={doors.length} onChange={(event) => change(divide(levels, Number(event.currentTarget.value)))}>
          <option value={0}>None</option>
          {numbers.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      {doors.map((door, index) => {
        const name = doorName(doors, index);
        const end = (side: keyof Door, low: number, high: number) => (
          <select
            class={doorSelect}
            aria-label={`${name}, ${side} level`}
            value={door[side]}
            onChange={(event) => change(doors.map((old, i) => i === index ? { ...door, [side]: Number(event.currentTarget.value) } : old))}
          >
            {numbers.slice(low - 1, high).map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        );
        return (
          <div key={index} class={doorLine}>
            <span class="flex-1">{name}</span>
            {end('from', (doors[index - 1]?.to ?? 0) + 1, door.to)}
            to
            {end('to', door.from, (doors[index + 1]?.from ?? levels + 1) - 1)}
          </div>
        );
      }).reverse()}
    </div>
  );
}

/** What is asked about a shelf only. */
function ShelfFields({ draft, names, isNew, portable, onChange }: ShelfFieldsProps) {
  const last = names.at(-1);
  const doors = doorsOf(draft);
  const resize = (tiers: number) => onChange({
    tiers,
    doors: draft.doors?.filter(({ from }) => from <= tiers).map(({ from, to }) => ({
      from, to: to === draft.tiers ? tiers : Math.min(to, tiers),
    })) ?? null,
  });
  return (
    <>
      {!draft.locations && (
        <div class="field">
          <span>How many levels?</span>
          <Stepper label="levels" most={MAX_TIERS} value={draft.tiers} onChange={resize} />
          {!isNew && <small>New ones go on top. To take some away, clear the highest ones first.</small>}
        </div>
      )}
      {isNew && (
        <div class="field">
          <span>How many shelves like this?</span>
          <Stepper label="shelves" most={MAX_SHELVES} value={draft.shelves} onChange={(shelves) => onChange({ shelves })} />
          {draft.shelves > 1 && (
            <small>
              {!last ? 'Each is called Shelf, and its ID tells it apart.' : names.length > 3 ? `${names[0]} to ${last}` : names.join(', ')}
            </small>
          )}
        </div>
      )}
      <Choice
        label="What does it look like?"
        value={draft.look}
        options={LOOKS.map((look) => [
          look,
          <>
            <RackSketch look={look} portable={portable} levels={draft.tiers} doors={doors} />
            {LOOK_NAMES[look]}
          </>,
        ])}
        onChange={(look) => onChange({ look })}
      />
      {draft.look === 'built-in' && <DoorFields levels={draft.tiers} doors={doors} change={(doors) => onChange({ doors })} />}
      {draft.locations && (
        <div class="mt-4 grid gap-2">
          {draft.locations.map((place, index, choices) => (
            <label key={index} class="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-2">
              <span>Level {index + 1}{index === 0 && ' (bottom)'}</span>
              <select class="min-w-0 text-ellipsis" value={place.code} onChange={(event) => {
                const other = choices.findIndex(({ code }) => code === event.currentTarget.value);
                const locations = [...choices];
                locations[index] = choices[other]!;
                locations[other] = place;
                onChange({ locations });
              }}>
                {choices.map((choice) => <option key={choice.code} value={choice.code}>{plainText(tagged(choice))}</option>)}
              </select>
            </label>
          )).reverse()}
        </div>
      )}
    </>
  );
}

interface SerialFieldProps {
  draft: Draft;
  /** The number that is saved at the moment. */
  saved: string | undefined;
  onChange: (change: Partial<Draft>) => void;
}

/** The box says that nobody can find the number out. An empty field only says that it is not filled in. */
function SerialField({ draft, saved, onChange }: SerialFieldProps) {
  const { serialNumber, serialUnknown } = draft;
  const label = useId();
  const typedAt = useRef(-Infinity);
  /** One in ten numbers has the check digit of a retail barcode, so one that was typed stays where it is. */
  const finish = (text: string, isScan = false) => {
    const code = cleanScannerCode(text);
    const assigned = (isScan || pieceLabel(code) || clearAsin(code) || readUbiquiti(code)) && assignScan(code, draft);
    if (assigned) {
      onChange(assigned);
      return true;
    }
    const serial = readSerialIn(code);
    if (serial && serial !== text) onChange({ serialNumber: serial });
    return false;
  };
  return (
    <div class="field serial relative">
      <label>
        <span id={label} class="mb-1 block font-semibold">Serial number</span>
        <input
          type="text"
          class="disabled:opacity-60"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck={false}
          disabled={serialUnknown}
          placeholder={serialUnknown ? 'Unknown' : ''}
          value={serialUnknown ? '' : serialNumber}
          onInput={(event) => onChange({ serialNumber: event.currentTarget.value })}
          onBlur={(event) => finish(event.currentTarget.value)}
          onKeyDown={(event) => {
            const isScan = event.timeStamp - typedAt.current < SCANNER_GAP;
            if (event.key.length === 1) typedAt.current = event.timeStamp;
            if (event.key === 'Tab' && isScan) finish(event.currentTarget.value, isScan);
            if (event.key === 'Enter' && finish(event.currentTarget.value, isScan)) event.preventDefault();
          }}
        />
      </label>
      <label class="serial-unknown absolute -top-4 right-0 flex h-touch cursor-pointer items-end gap-2 pb-1 pl-4">
        <input
          type="checkbox"
          class={tick}
          aria-describedby={label}
          checked={serialUnknown}
          onChange={() => onChange({ serialUnknown: !serialUnknown })}
        />
        Unknown
      </label>
      {serialUnknown && saved && <small role="status" class="mt-2 block">Saving takes the number {saved} out.</small>}
    </div>
  );
}

interface ShelfFieldsProps {
  draft: Draft;
  /** What the shelves will be called. */
  names: string[];
  isNew: boolean;
  portable: boolean;
  onChange: (change: Partial<Draft>) => void;
}

function KindField({ value, saved, onChange }: { value: string; saved: string | undefined; onChange: (value: string) => void }) {
  const list = useId();
  const { data: kinds = STARTER_KINDS } = useOnce(['kinds'], api.kinds);
  return (
    <Field label="Kind">
      <input
        type="text"
        list={list}
        required
        maxLength={MAX_KIND}
        placeholder="Manual, Paper, Book…"
        autocomplete="off"
        value={value}
        onInput={(event) => onChange(event.currentTarget.value)}
        onBlur={() => onChange(knownKind(value, kinds.filter((kind) => kind !== saved)) ?? value.trim())}
      />
      <datalist id={list}>
        {kinds.map((kind) => <option key={kind} value={kind} />)}
      </datalist>
    </Field>
  );
}

const plastic = 'flex min-h-touch cursor-pointer items-center justify-center gap-0.5 rounded-md border border-ink/25 font-condensed font-semibold ' +
  '[background:var(--sheen,none)_var(--plastic,var(--surface))] text-[color:var(--plastic-ink,var(--ink))] [&_.icon]:size-4 [&_.icon]:stroke-3 ' +
  'outline-offset-1 outline-ink peer-checked:outline-2 peer-focus-visible:outline-3 peer-focus-visible:outline-dashed';

export function BinColors({ value, onChange }: { value: BinColor | null; onChange: (color: BinColor | null) => void }) {
  const group = useId();
  return (
    <fieldset class="@container mx-0 mt-4 mb-0 min-w-0 border-0 p-0">
      <legend class="mb-2 p-0 font-semibold">Bin color</legend>
      <div class="grid grid-cols-4 gap-2 @min-[32rem]:grid-cols-6">
        {[null, ...BIN_COLORS].map((color) => (
          <label key={color ?? 'none'}>
            <input class="peer unseen min-h-0 p-0" type="radio" name={group} checked={color === value} onChange={() => onChange(color)} />
            <span class={plastic} data-bin-color={color}>
              {color === value && <Icon name="check" />}
              {color ? color[0]!.toUpperCase() + color.slice(1) : 'None'}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const leaveEdit = () => ask({ question: 'Leave without saving?', yes: 'Discard', no: 'Keep editing' });

function ThingForm({ saved, onLatest, parent, hasFactoryLogin, attributes = [], initial, offers, portable: initiallyPortable = null, isHolding = false, submit, isNew = false, last, nextFields, onSave, children }: FormProps) {
  const [draft, setDraft] = useKeptDraft('thing', initial, (kept) => readDraft(initial, kept));
  const [before, setBefore] = useDraft(saved ? 'edit basis' : null, { draft: initial, portable: initiallyPortable, attributes },
    (kept) => ({ ...kept, attributes: [...kept.attributes, ...attributes.filter((field) => pairingName(field.name))] }),
    (basis) => ({ ...basis, attributes: publicAttributes(basis.attributes) }));
  const [stale, setStale] = useState(false);
  if (isNew && !offers.includes(draft.offer)) setDraft({ ...draft, offer: initial.offer });
  const [isPortable, setPortable] = useKeptDraft('portable', initiallyPortable);
  const builtIn = draft.offer === 'shelf' && draft.look === 'built-in';
  const layout = isNew && draft.offer === 'organizer' ? chosenLayout(draft) : undefined;
  const { toolbox, grid } = layout ?? {};
  const portable = !builtIn && (isPortable ?? (Boolean(toolbox ?? grid) || OFFERS[draft.offer].portable));
  const { busy, error, run } = useAction();
  const { type } = OFFERS[draft.offer];
  const oneOff = draft.offer === 'one-off';
  const lots = editableLots(draft);
  const login = useFactoryFields(hasFactoryLogin ? saved?.id : undefined);
  const addFood = isNew && draft.offer === 'food' && lots ? `Add ${totalOf(lots)}` : undefined;
  const addCheck = useRef<() => boolean>(null);
  const nextCheck = useRef<() => boolean>(null);
  const item = !isPlaceOffer(draft.offer);
  const extra = useAttributes(attributes, oneOff, item, nextFields, draft.offer === 'asset' ? {
    numbers: [draft.serialNumber, ...linesOf(draft.identifiers)],
    canSetModel: !draft.product && !draft.model.trim(),
    addIdentifier: (eui) => setDraft({ ...draft, identifiers: decideLine(draft.identifiers, eui, '', true) }),
    setModel: (model) => setDraft({ ...draft, model }),
    setDevice: (serialNumber) => setDraft((current) => ({
      ...current,
      ...(!current.serialNumber && !current.serialUnknown && { serialNumber }),
      ...(!current.product && !current.vendor.trim() && { vendor: 'Ubiquiti' }),
    })),
  } : undefined);
  const pairing = item && extra.fields.some(({ name }) => pairingName(name));
  const accepted = useRef<string>(undefined);
  const lookup = (
    <Lookup
      draft={draft}
      offers={isNew ? offers : []}
      extra={extra}
      onApply={(changes: Partial<Draft>) => setDraft((before) => withOffer({ ...before, ...changes }, changes.offer ?? before.offer))}
    />
  );
  const label = useLabelPhotos({
    form: isNew ? 'Add' : 'Edit',
    lookup: !oneOff && lookup,
    login: draft.offer === 'asset' ? login : undefined,
    ...(oneOff && { needs: ['name'] as const, photoPrompt: 'Add a photo' }),
    product: draft.product,
    unknownSerial: draft.serialUnknown ? draft.serialNumber : undefined,
    ...(lots && { needs: PACKAGE_FIELDS }),
    fields: lots ? TRACKED : CONFIRMED[draft.offer] ?? [],
    contentOf: (field) => contentOf(draft, field),
    onDecide: (proposal, isWanted) => setDraft((before) => applyProposal(before, proposal, isWanted)),
    submit,
  });
  const changedNote = !!draft.note && draft.note !== initial.note;
  const changed = saved && (login.changed || label.hasPhotos || extra.changed || isPortable !== before.portable || JSON.stringify(draft) !== JSON.stringify(before.draft));
  useBeforeLeaving(changed ? leaveEdit : undefined);
  const loadLatest = () => run(async () => {
    if (!saved || !onLatest) return;
    const latest = await api.detail(saved.id);
    const fresh = { ...toDraft(latest.thing, latest.contents), version: latest.version };
    const { draft: merged, conflicts } = mergeEdit(before.draft, draft, fresh, latest.thing.tags);
    const fields = mergeAttributes(before.attributes, extra.fields, latest.attributes, conflicts);
    const warnings = [
      conflicts.length && `Also changed elsewhere: ${conflicts.join(', ')}.`,
      login.changed && 'Check the factory login before saving. It may have changed.',
    ].filter(Boolean);
    if (warnings.length && !await ask({
      question: 'Keep your changes?',
      note: warnings.join(' '),
      yes: 'Keep mine',
      no: 'Cancel',
    })) return;
    if (isPortable === before.portable) setPortable(latest.thing.portable);
    setBefore({ draft: fresh, portable: latest.thing.portable, attributes: latest.attributes });
    setDraft(merged);
    extra.replace(fields);
    onLatest(latest);
    setStale(false);
  });
  useContent({ isUnsaved: login.changed || label.hasPhotos || isFilledIn(draft, initial.product) || changedNote || extra.changed, isSending: busy || extra.busy });
  const chosen = draft.offer === 'asset' ? typeOf(draft) : null;
  const isRack = draft.offer === 'shelf';
  const fixed = saved !== undefined && isPart(saved);
  const tier = saved?.tier ?? (isRack ? 0 : null);
  const unnamed = saved?.slot ?? defaultName({ type, product: chosen, tier, toolbox: saved?.toolbox ?? toolbox, grid: saved?.grid ?? grid });
  const shownName = nameOf(draft, saved);
  const name = shownName.trim();
  const { data: taken } = useOnce(
    ['names of places'],
    isNew && isRack && (async () => (await api.overview()).places.filter(isPlace).map(({ name }) => name)),
  );
  const names = isRack ? numberedNames(name, draft.shelves, taken ?? []) : [name];
  const serialNumber = type === 'asset' ? readSerial(cleanUnitNumber(serialToStore(draft))).serialNumber : '';
  const print = useLabelOption(
    { type, tier, name: names[0] || unnamed, assetTag: type === 'asset' ? draft.assetTag : '', serialNumber },
    isRack ? { names: names.map((each) => each || unnamed), tiers: draft.tiers, portable, look: draft.look, doors: builtIn ? doorsOf(draft) : [] }
      : toolbox && { name: name || unnamed, cases: caseNames(draft, toolbox.slots), portable },
    draft.offer === 'bin' && Boolean(draft.split),
    isNew && !oneOff,
    parent,
  );
  const emptyAsset = isNew && draft.offer === 'asset' && !name && !chosen && !parent
    && !serialNumber && !draft.identifiers.trim() && !draft.assetTag.trim();
  const disabled = emptyAsset || busy || label.isReading || (item && extra.defining) || print.unavailable || (!!draft.note && !completeNote(draft.note));
  const typedAt = useRef(-Infinity);

  const input = (key: 'barcode' | 'assetTag' | 'price' | 'seller' | 'elevation', attributes: Record<string, unknown> = {}) => (
    <input
      type="text"
      autocomplete="off"
      {...attributes}
      value={draft[key]}
      onInput={(event) => setDraft({ ...draft, [key]: event.currentTarget.value })}
    />
  );
  const mobility = isPlaceOffer(draft.offer) && !fixed && !builtIn && (
    <Choice
      label={isRack ? 'Is it on wheels?' : 'Does it move?'}
      value={portable ? 'portable' : 'stationary'}
      options={[
        ['stationary', isRack ? 'No' : 'Stationary'],
        ['portable', isRack ? 'Yes' : 'Portable'],
      ]}
      onChange={(value) => setPortable(value === 'portable')}
    />
  );
  const tag = type === 'asset' && login.editor(
    <Field label="Asset tag" hint="Optional">
      {input('assetTag', { autocapitalize: 'characters', spellcheck: false })}
    </Field>,
    label.sticker,
  );
  const nameField = (
    <NameField
      value={shownName}
      unnamed={oneOff ? 'Title or name' : unnamed}
      required={oneOff}
      onChange={(name) =>
        setDraft((before) => ({
          ...before,
          name,
          isNameTyped: saved !== undefined,
          ...(before.offer !== 'asset' && { readName: '' }),
        }))
      }
    />
  );

  return (
    <form
      class="form thing-form [&>.notice>p:last-child]:scroll-mb-[6rem]"
      inert={stale && busy}
      onKeyDown={(event) => {
        // A scanner presses Enter after the serial number, before anyone has said what this is, or whether it is the last one.
        const isInField = event.target instanceof HTMLInputElement && event.target.type !== 'file';
        const isScan = event.timeStamp - typedAt.current < SCANNER_GAP;
        if (event.key.length === 1) typedAt.current = event.timeStamp;
        if (event.key !== 'Enter' || !isInField || !isNew) return;
        if ((!name && !chosen) || (last?.product && isScan)) event.preventDefault();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (stale || emptyAsset || (item && extra.defining) || print.unavailable) return;
        const repeat = event.submitter?.getAttribute('value') === 'next'
          ? extra.fields.filter(({ name }) => pairingName(name)).map((field) => ({ ...field, value: '' }))
          : undefined;
        void run(async () => {
          const patch = {
            ...toPatch(draft, portable, saved),
            ...(isNew ? draft.tags?.length && { tags: draft.tags } : draft.tags && tagPatch(draft.originalTags, draft.tags)),
            ...(isNew && draft.note && { notes: [noteOf(draft.note)] }),
            ...(type === 'asset' && login.patch),
            ...(item && extra.patch.length > 0 && { attributes: extra.patch }),
          };
          const key = JSON.stringify(patch.attributes);
          let confirmed = false;
          const confirmAdd = () => confirmed ||= (repeat ? nextCheck : addCheck).current?.() ?? false;
          const save = (keep: boolean) => onSave(keep && patch.attributes
            ? { ...patch, attributes: patch.attributes.map((edit) => ({ ...edit, keepAnyway: true })) }
            : patch, label.photos, label.confirmed, repeat, print.print, confirmAdd);
          try {
            await save(!!key && accepted.current === key);
          } catch (error) {
            if (saved && error instanceof Conflict && error.message.startsWith('This changed while you were editing')) setStale(true);
            if (!(error instanceof PairingWarning)) throw error;
            if (await ask({ question: 'Keep the pairing code anyway?', note: error.message, yes: 'Keep anyway', no: 'Check again' })) {
              accepted.current = key;
              await save(true);
            }
          }
        });
      }}
    >
      {isNew && nameField}
      {offers.length > 1 && (
        <Choice
          label="What is it?"
          value={draft.offer}
          options={offers.map((offer) => [offer, OFFER_NAMES[offer]] as const)}
          onChange={(offer) => setDraft(withOffer(draft, offer))}
        />
      )}
      {isNew && mobility}
      {!item && label.photos.some((photo) => photo.keep) && <Notice tone="warn">Saving a place leaves out the item photos.</Notice>}
      {type === 'asset' && saved?.lots && <Notice tone="warn">Saving as an asset removes the quantity, lot numbers and dates.</Notice>}
      {draft.offer === 'consumable' && (
        <div class="ticks">
          <label>
            <input type="checkbox" checked={!!lots} onChange={(event) => setDraft(trackLots(draft, event.currentTarget.checked))} />
            <span>
              Track lots and dates
              {!lots && draft.lots && <small role="status">Saving keeps the {parseAmount(draft.quantity)?.estimate ? 'estimate' : 'quantity'} but removes the lot numbers and dates.</small>}
            </span>
          </label>
        </div>
      )}
      {lots && parseAmount(draft.quantity)?.estimate && <Notice tone="warn">Saving replaces the estimate with the lot quantities.</Notice>}
      {lots && lots.length > 1 && <p><small>Quantity, lot number and date from a photo go into Lot 1.</small></p>}
      {item && (oneOff ? lookup : label.panel)}
      {!isNew && nameField}
      <div class={draft.note ? '' : 'flex flex-wrap items-center gap-x-4 [&>.link]:mt-0'}>
        <TagPicker tags={draft.tags ?? saved?.tags} busy={busy}
          change={(tags) => setDraft({ ...draft, tags, originalTags: draft.originalTags ?? saved?.tags ?? [] })} />
        {isNew && <NewNote note={draft.note} change={(note) => setDraft({ ...draft, note })} />}
      </div>
      {oneOff && (
        <div class="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
          <KindField value={draft.oneOffKind} saved={saved?.oneOffKind} onChange={(oneOffKind) => setDraft((before) => ({ ...before, oneOffKind }))} />
          {extra.scanned}
        </div>
      )}

      {isRack && <ShelfFields draft={draft} names={names} isNew={isNew} portable={portable} onChange={(change) => setDraft({ ...draft, ...change })} />}
      {!isNew && mobility}
      {draft.offer === 'bin' && !fixed && !saved?.organizer && !saved?.toolbox && !saved?.grid && (
        <div class="ticks">
          <label>
            <input type="checkbox" checked={draft.hideWhenEmpty} onChange={(event) => setDraft({ ...draft, hideWhenEmpty: event.currentTarget.checked })} />
            Hide when empty
          </label>
        </div>
      )}
      {layout && <LayoutPicker layout={layout} binColor={draft.binColor} change={(layout) => setDraft({ ...draft, layout })} canTurn />}
      {draft.offer === 'bin' && !fixed && !draft.split && !saved?.split && !saved?.organizer && !saved?.toolbox && !saved?.grid && (
        <BinLook value={draft.binLook} binColor={draft.binColor} change={(binLook) => setDraft({ ...draft, binLook })} />
      )}
      {type === 'bin' && !isRack && !fixed && (
        <BinColors value={draft.binColor} onChange={(binColor) => setDraft({ ...draft, binColor })} />
      )}
      {toolbox && (
        <NewCases
          slots={toolbox.slots} names={draft.caseNames ?? []} grid={draft.caseGrid ?? DEFAULT_GRID}
          change={({ names = draft.caseNames, grid = draft.caseGrid }) => setDraft({ ...draft, caseNames: names, caseGrid: grid })}
        />
      )}
      {isNew && draft.offer === 'bin' && !draft.binLook && (draft.split ? (
        <SplitPicker value={draft.split} color={draft.binColor} onChange={(split) => setDraft({ ...draft, split })} />
      ) : (
        <button type="button" class="wide" onClick={() => setDraft({ ...draft, split: { axis: 'across', cuts: [3] } })}>Split bin</button>
      ))}
      {type === 'consumable' && (
        <>
          {lots ? (
            <LotEditor lots={lots} food={draft.offer === 'food'} onRemoveFirst={label.forgetLot} onChange={(lots) => setDraft({ ...draft, lots })} />
          ) : (
            <AmountField value={draft.quantity} change={(quantity) => setDraft({
              ...draft, quantity, ...(quantity && draft.level === 'out' && { level: 'plenty' }),
            })} />
          )}
          {!lots && parseAmount(draft.quantity)?.quantity == null && (
            <Choice
              label="How much is left?"
              value={draft.level}
              options={LEVELS.map((level) => [level, level[0]!.toUpperCase() + level.slice(1)] as const)}
              onChange={(level) => setDraft({ ...draft, level, ...(level === 'out' && { quantity: '' }) })}
            />
          )}
          <Field label="Barcode">{input('barcode')}</Field>
        </>
      )}
      {draft.offer === 'asset' && (
        <>
          {last?.product && <p role="status" class="added-one-off text-quiet wrap-anywhere">Added <a href={`/${last.code}`}><Name of={last} /></a> {last.serialNumber}</p>}
          <SerialField
            draft={draft}
            saved={saved?.serialNumber}
            onChange={(change) => setDraft({ ...draft, ...change })}
          />
          {tag}
          <Field label="Other numbers of this unit" hint="Transparency label, MAC address or other ID · one per line">
            <textarea
              rows={Math.max(1, linesOf(draft.identifiers).length)}
              spellcheck={false}
              value={draft.identifiers}
              onInput={(event) => setDraft({ ...draft, identifiers: event.currentTarget.value })}
            />
          </Field>
          <ProductFields draft={draft} onChange={(change) => setDraft({ ...draft, ...change })} />
        </>
      )}
      <OptionalDetails collapsed={oneOff}>
        {oneOff && label.panel}
        {oneOff && extra.editor}
        {type === 'asset' && (
          <>
            {oneOff && tag}
            <div class="pair">
              <Field label="Bought on">
                <DateInput value={draft.purchaseDate} onChange={(purchaseDate) => setDraft({ ...draft, purchaseDate })} />
              </Field>
              <div class="money">
                <Field label="Price">{input('price', { inputMode: 'decimal', placeholder: '0.00' })}</Field>
                <CurrencySelect value={draft.currency} onChange={(currency) => setDraft({ ...draft, currency })} />
              </div>
            </div>
            <Field label="Seller">{input('seller')}</Field>
          </>
        )}
        {type !== 'consumable' && type !== 'location' && !isRack && !fixed && (
          <Field label="Rack position">
            {input('elevation')}
          </Field>
        )}
        {type === 'asset' && (
          <div class="ticks">
            <label class="items-center">
              <input
                type="checkbox"
                checked={draft.holdsThings}
                disabled={isHolding && draft.holdsThings}
                onChange={() => setDraft({ ...draft, holdsThings: !draft.holdsThings })}
              />
              <span>
                Other things can go inside
                <small class="block">
                  {isHolding
                    ? 'Something is inside, so this stays on. Move everything out to turn it off.'
                    : 'For a server with cards or a toolbox.'}
                </small>
              </span>
            </label>
          </div>
        )}
        <Field label="Description">
          <textarea
            rows={3}
            value={draft.description}
            onInput={(event) => setDraft({ ...draft, description: event.currentTarget.value })}
          />
        </Field>
      </OptionalDetails>
      {item && !oneOff && extra.editor}
      {isNew && !oneOff && print.panel}
      <Problem text={stale ? 'This changed while you were editing it. Load the latest version to keep your changes.' : error} reveal />
      {stale && error && !error.startsWith('This changed while you were editing') && <Problem text={error} reveal />}
      <div class="buttons sticky">
        {children}
        {stale && <button type="button" class="primary" disabled={busy} onClick={loadLatest}>Load latest</button>}
        <ConfirmButton type="submit" class={stale ? '' : 'primary'} disabled={disabled || stale} question={addFood && `${addFood}?`} afterCheck={addCheck}>
          {label.isReading ? 'Reading the photo…' : item && extra.defining ? 'Finish the new attribute first' : submit}
        </ConfirmButton>
        {isNew && (chosen || (pairing && !oneOff)) && (
          <ConfirmButton type="submit" value="next" disabled={disabled} question={addFood && `${addFood} & next?`} afterCheck={nextCheck}>Add &amp; next</ConfirmButton>
        )}
      </div>
    </form>
  );
}

function OptionalDetails({ collapsed, children }: { collapsed: boolean; children: ComponentChildren }) {
  if (!collapsed) return <>{children}</>;
  return (
    <details class="optional-details mt-3">
      <summary>Photo, description and more</summary>
      {children}
    </details>
  );
}

/** Different makers can use the same short serial number, so this asks and does not refuse. */
async function isMeantToBeAnother({ serialNumber, identifiers = [] }: ThingPatch): Promise<boolean> {
  for (const number of [serialNumber ?? '', ...identifiers]) {
    if (!number.trim()) continue;
    const taken = (await api.scan(number)).find((thing) => isUnitNumberOf(number, thing));
    if (!taken) continue;
    if (pieceLabel(number)) throw new Error(`This is the same piece as ${tagged(taken)}. Its label is already saved.`);
    const note = `${tagged(taken)} already has the number ${number}.`;
    return ask({ question: 'Add another thing with the same number?', note, yes: 'Add another', isHarmless: true });
  }
  return true;
}

function assignScan(code: string, { identifiers, partNumbers, product: chosen, vendor }: Pick<Draft, 'identifiers' | 'partNumbers' | 'product' | 'vendor'>) {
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

interface AddProps {
  parent: Thing | null;
  firstNote?: NoteDraft | undefined;
  /** Where it goes in the case that the parent is. */
  compartment?: string | undefined;
  words?: string;
  /** The page behind the form is about this place, so there is nothing to choose. */
  isPlaceSettled?: boolean;
  offer: string | null;
  serialNumber?: string;
  /** Several shelves can be added at once. Their levels are not in the list. */
  onAdded: (things: Thing[]) => void;
  /** It was stowed instead of added, and that was taken back. */
  onUndone?: (thing: Thing) => void;
  onRepeat: (thing: Thing) => void;
  children?: ComponentChildren;
}

function AddForm({ parent, compartment: spot, isPlaceSettled = false, offer, serialNumber = '', words = '', firstNote, onAdded, onUndone, onRepeat, children }: AddProps) {
  const values = useContext(Kept);
  const [pending, setPending] = useKeptDraft<string | null>('addRequest', null);
  const [last, setLast] = useState<Thing>();
  const [nextNote, setNextNote] = useState(firstNote);
  const [nextFields, setNextFields] = useState<DraftAttribute[]>([]);
  const form = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!last) return;
    const field = form.current?.querySelector<HTMLElement>(nextFields.length ? '.pairing-field .pairing-line input' : last.product ? '.serial input' : 'input[name=name]');
    if (!nextFields.length || !isTouch()) field?.focus();
    if (last.product || nextFields.length) field?.scrollIntoView({ block: 'center' });
  }, [last]);
  const checked = useRef<string>(undefined);
  const [place, setPlace] = useKeptDraft<Thing | undefined>('where', undefined);
  const [choosing, setChoosing] = useState(false);
  // Nothing stands on a shelf itself, so its level is still to be chosen.
  const isSettled = isPlaceSettled && !(parent && isShelf(parent));
  const target = isSettled ? parent : (place ?? parent);
  const compartment = target?.id === parent?.id ? spot : undefined;
  const offers = offeredTypes(target);
  const opening = readOpening(offer);
  const wanted = opening && offers.includes(opening.offer) ? opening.offer : 'asset';
  const portable = opening?.offer === wanted && opening.portable !== OFFERS[wanted].portable ? opening.portable : null;
  const blank = { ...EMPTY, note: nextNote };

  return (
    <div ref={form}>
      <Section
        title="Where"
        action={
          !isSettled && (
            <button type="button" class="link" onClick={() => setChoosing(!choosing)}>
              {choosing ? 'Cancel' : 'Change'}
            </button>
          )
        }
      >
        {target ? (
          <>
            <Whereabouts thing={{ ...target, path: [...target.path, target], compartment }} />
            {!choosing && <HolderNotice holder={target} onAllowed={setPlace} onLevel={setPlace} />}
          </>
        ) : (
          <p class="text-sm text-quiet">No place chosen.</p>
        )}
        {choosing && (
          <ThingPicker
            places
            label="Code or name of the place"
            check={holderProblem}
            onPick={(chosen) => {
              setPlace(chosen);
              setChoosing(false);
            }}
          />
        )}
      </Section>
      <ThingForm
        key={last?.id}
        parent={target}
        last={last}
        nextFields={nextFields}
        initial={last?.oneOffKind ? { ...blank, offer: 'one-off', oneOffKind: last.oneOffKind }
          : last && nextFields.length ? { ...blank, offer: last.type === 'consumable' ? 'consumable' : 'asset', name: last.name, product: last.product }
          : last?.product ? { ...blank, offer: 'asset', product: last.product }
            : withOffer({
              ...blank, serialNumber, ...assignScan(serialNumber, EMPTY), name: words.split('\n')[0]!.slice(0, MAX_NAME),
              description: words.length > MAX_NAME || words.includes('\n') ? words : '',
            }, wanted)}
        offers={offers}
        portable={portable}
        submit="Add"
        isNew
        onSave={async ({ shelves, ...patch }, photos, label, repeat, print, confirmAdd) => {
          const twin = patch.type === 'consumable' && (await usedUpTwin(patch.name, patch.barcode));
          if (patch.food && !twin && !confirmAdd?.()) return;
          const requestId = pending ?? crypto.randomUUID();
          setPending(requestId);
          const into = target?.id ?? null;
          if (shelves !== undefined) {
            const { name, description = '', portable = false, look = 'steel', tiers = 1 } = patch;
            const input = { name, description, portable, look, tiers, notes: patch.notes, tags: patch.tags, count: shelves, parent: into, ...(patch.doors && { doors: patch.doors }) };
            const added = await api.createShelves(input, requestId);
            print?.(added);
            onAdded(added.filter(isShelf));
            return;
          }
          const numbers = JSON.stringify([patch.serialNumber, patch.identifiers]);
          if (checked.current !== numbers && !(await isMeantToBeAnother(patch))) return;
          checked.current = numbers;
          if (twin) {
            const { lots, quantity, level, food } = patch;
            const isDescribed = lots?.some(({ number, date }) => number.trim() || date);
            const answer = await stowAgain(twin, {
              into: target ?? undefined, level: level ?? undefined, estimate: patch.estimate ?? undefined, canAdd: true, hasNewNote: !!patch.notes, hasNewTags: !!patch.tags,
              // A food starts with one that nobody typed.
              amount: lots && quantity === 1 ? undefined : quantity ?? undefined,
              ...(lots && isDescribed && { lots, food, onLots: (lots) => { patch = { ...patch, lots, quantity: totalOf(lots) }; } }),
            });
            if (!answer) return;
            if (answer !== 'new') {
              await keepPhotos(answer.id, photos);
              if (compartment && into) await api.move(answer.id, { ...confirmedMove(answer, target), compartment });
              onAdded([answer]);
              sayStowed(answer, () => onUndone?.(answer));
              return;
            }
          }
          const created = await api.create({ ...patch, parent: into, ...(compartment && { compartment }) }, requestId);
          print?.([created, ...(created.toolbox ? (await api.detail(created.id)).contents : [])]);
          if (!isPlace(created)) {
            rememberLabel(created.id, label);
            await keepPhotos(created.id, photos);
          }
          if (created.oneOffKind || repeat) {
            setNextNote(patch.notes?.[0]);
            setNextFields(repeat ?? []);
            if (values) {
              for (const photo of photos) URL.revokeObjectURL(photo.preview);
              values.clear();
              values.set('preset', created.product);
            }
            checked.current = undefined;
            setPlace(target ?? undefined);
            setPending(null);
            setLast(created);
            onRepeat(created);
            return;
          }
          onAdded([created]);
        }}
      >
        {children}
      </ThingForm>
      {last?.oneOffKind && <p role="status" class="added-one-off text-quiet wrap-anywhere">Added <a href={`/${last.code}`}><Name of={last} /></a></p>}
    </div>
  );
}

const isWorthKeeping = (values: ReadonlyMap<string, unknown>) => {
  const draft = values.get('thing') as Draft | undefined;
  const photos = (values.get('photos') ?? []) as TakenPhoto[];
  const preset = values.get('preset') as Product | undefined;
  return values.get('addRequest') != null || photos.length > 0 || hasAttributeDraft(values) || !!draft?.note || (draft !== undefined && isFilledIn(draft, preset));
};

/** Pressing another tab by mistake loses nothing. The next visit goes on with what was filled in. */
export function NewPage({ parent, offer, scanned }: { parent: string | null; offer: string | null; scanned: string }) {
  useTitle('Add');
  const { data, error } = useOnce([parent], async () => (parent ? (await api.detail(parent)).thing : null));
  const [{ values, isContinued }, setUnfinished] = useState(() => openUnfinished(location.search, isWorthKeeping));
  const [round, setRound] = useState(0);
  const startOver = () => {
    forgetUnfinished();
    setUnfinished(openUnfinished(location.search, isWorthKeeping));
    setRound(round + 1);
  };
  if (data === undefined) return <PendingPage error={error} />;
  return (
    <main>
      <h1>Add something</h1>
      {isContinued && (
        <Notice tone="good">
          <p>{values.get('addRequest') ? 'Try Add again to check whether the last save went through.' : 'You filled this in before and did not save it.'}</p>
          <button type="button" class="link" onClick={startOver}>
            Start over
          </button>
        </Notice>
      )}
      <Kept.Provider value={values}>
        <AddForm
          key={round}
          parent={data}
          offer={offer}
          serialNumber={cleanUnitNumber(scanned)}
          onRepeat={() => setUnfinished({ values, isContinued: false })}
          onAdded={([first, ...more]) => {
            forgetUnfinished();
            const parent = first!.path.at(-1);
            navigate(more.length === 0 ? `/${first!.code}` : parent ? `/${parent.code}` : '/places', { replace: true });
          }}
        />
      </Kept.Provider>
    </main>
  );
}

interface AddDialogProps extends Pick<AddProps, 'offer' | 'onAdded' | 'onUndone' | 'words' | 'compartment' | 'firstNote'> {
  /** Where the new thing goes, or null to leave that to the person. */
  into: Thing | null;
  onClose: () => void;
}

/** Adds a thing without leaving the page. */
export function AddDialog({ into, compartment, offer, words = '', firstNote, onAdded, onUndone, onClose }: AddDialogProps) {
  const form = useRef<HTMLDivElement>(null);
  const [repeating, setRepeating] = useState(false);
  useEffect(() => {
    if (!isTouch()) form.current?.querySelector<HTMLInputElement>('input[name=name]')?.focus();
  }, []);
  return (
    <Dialog title="New item" focusNothing onClose={onClose}>
      {(close, finish, isSending) => (
        <div ref={form}>
          <AddForm
            parent={into}
            compartment={compartment}
            words={words}
            firstNote={firstNote}
            isPlaceSettled={into !== null}
            offer={offer}
            onRepeat={(thing) => {
              setRepeating(true);
              onAdded([thing]);
            }}
            onUndone={onUndone}
            onAdded={(things) => {
              onAdded(things);
              finish();
            }}
          >
            <button type="button" disabled={isSending} onClick={close}>
              {repeating ? 'Done' : 'Cancel'}
            </button>
          </AddForm>
        </div>
      )}
    </Dialog>
  );
}

function toDraft(thing: Thing, contents: Thing[]): Draft {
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

export function EditPage({ code }: { code: string }) {
  const { data: opened, error, reload: refresh } = useOnce([code], () => api.detail(code));
  const [latest, setLatest] = useState<ThingDetail>();
  const data = latest ?? opened;
  const reload = async () => { await refresh(); setLatest(undefined); };
  const save = useRepeatedSave('edit');
  const discard = useRepeatedSave('delete thing');
  const [choosing, setChoosing] = useState(false);
  const [asked, setAsked] = useState<Thing | null>();
  const { busy, error: actionError, run } = useAction();
  const thing = data?.thing;
  useTitle(`Edit ${thing ? tagged(thing) : code}`);
  if (!thing) return <PendingPage error={error} />;

  const draft = toDraft(thing, data.contents);
  const parent = thing.path.at(-1);
  const moveTo = (to: Thing | null) =>
    run(async () => {
      sayMoved(thing, await api.move(thing.id, confirmedMove(thing, to)));
      navigate(`/${thing.code}`);
    });
  const recheck = async (place: Thing) => {
    const { thing: source } = await api.detail(thing.id);
    if (destinationProblem(source, place)?.alreadyThere) return;
    await reload();
    throw new Error(movedSince(source));
  };
  const choose = (to: Thing | null) => moveQuestion(thing, to) ? setAsked(to) : moveTo(to);
  const remove = async () => {
    const note = isShelf(thing) ? 'Its levels are deleted too.' : thing.split ? 'Its slots are deleted too.' : 'Its photos and receipts are deleted too.';
    if (!(await ask({ question: `Delete ${tagged(thing)}?`, note, yes: 'Delete' }))) return;
    void run(async () => {
      await discard((key) => api.remove(thing.id, data.deleteVersion, key));
      navigate(parent ? `/${parent.code}` : '/', { replace: true });
    });
  };

  return (
    <main>
      <h1>
        Edit <Name of={thing} />
      </h1>
      <ThingManuals data={data} refresh={reload} />
      <ThingForm
        saved={thing}
        onLatest={setLatest}
        hasFactoryLogin={data.hasFactoryLogin}
        attributes={data.attributes}
        initial={{ ...draft, version: data.version }}
        offers={draft.locations || (isShelf(thing) && (!parent || parent.type === 'location')) ? ['location', 'shelf'] : isPlace(thing) ? [] : thing.type === 'asset' && !thing.product ? ['asset', 'one-off', 'consumable', 'food'] : ['asset', 'consumable', 'food']}
        portable={thing.portable}
        isHolding={thing.contentCount > 0 || !!thing.hasHiddenContents}
        submit="Save"
        onSave={async ({ holdsThings, shelves: _, ...patch }, photos, label) => {
          if (patch.levels && !(await ask({
            question: `Make ${tagged(thing)} a shelf?`,
            note: 'The locations inside become fixed levels. They can no longer be moved separately.',
            yes: 'Make shelf',
          }))) return;
          if (isShelf(thing) && patch.type === 'location' && !(await ask({
            question: `Make ${tagged(thing)} a location?`,
            note: `Its levels become locations inside it.${thing.doors?.length ? ' Its doors are not kept.' : ''}`,
            yes: 'Make location',
          }))) return;
          // Someone may have allowed it elsewhere since this form was opened.
          const saved = await save((key) => api.update(thing.id, holdsThings === thing.holdsThings ? patch : { ...patch, holdsThings }, key));
          rememberLabel(thing.id, label);
          await keepPhotos(thing.id, photos);
          navigate(`/${saved.code}`, { replace: true });
        }}
      />
      <Problem text={actionError} />
      {isTier(thing) && (
        <Section title="Where it is">
          <Whereabouts thing={thing} links />
          <p>
            It stays in its shelf. <a href={`/${parent?.code}/edit`}>Edit the shelf</a> to change how many levels it has.
          </p>
        </Section>
      )}
      {thing.slot && (
        <Section title="Where it is">
          <Whereabouts thing={thing} links />
          <p>This slot stays in its bin. <a href={`/${parent?.code}`}>Open the bin</a> to change the split.</p>
        </Section>
      )}
      {isPlace(thing) && !isPart(thing) && (
        <Section
          title="Where it is"
          action={
            <button type="button" class="link" onClick={() => setChoosing(!choosing)}>
              {choosing ? 'Cancel' : 'Move it'}
            </button>
          }
        >
          <Whereabouts thing={thing} />
          {choosing && (
            <>
              {thing.parent !== null && (
                <button type="button" class="wide" disabled={busy} onClick={() => choose(null)}>
                  Let it stand on its own
                </button>
              )}
              <ThingPicker
                places
                label="Code or name of the place"
                check={(place) => destinationProblem(thing, place)}
                recheck={recheck}
                onPick={choose}
              />
              {asked !== undefined && (
                <MoveQuestion
                  thing={thing}
                  to={asked}
                  onAnswer={(isYes) => {
                    setAsked(undefined);
                    if (isYes) void moveTo(asked);
                  }}
                />
              )}
            </>
          )}
        </Section>
      )}
      {!isPart(thing) && (
        <Section title="Delete">
          <p>For mistakes. If you sold it or threw it out, record that on its page instead.</p>
          <button type="button" class="danger" disabled={busy || thing.contentCount > 0 || thing.hasHiddenContents} onClick={remove}>
            Delete
          </button>
          {thing.hasHiddenContents ? <p>Move the <a href="/places">hidden bins</a> out first.</p> : thing.contentCount > 0 && <p>Move everything out of it first.</p>}
        </Section>
      )}
    </main>
  );
}
