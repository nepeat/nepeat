import type { ComponentChildren } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { DEFAULT_CURRENCY, moneyText } from '../../shared/money.js';
import { confirmedMove, destinationProblem, holderProblem, moveQuestion } from '../../shared/move.js';
import { offeredTypes, OFFERS, type Offer } from '../../shared/tree.js';
import { MAX_SHELVES, MAX_TIERS, type ThingPatch } from '../../shared/inputs.js';
import { isDefaultName, numberedNames } from '../../shared/names.js';
import type { LabelLength } from '../../shared/printing.js';
import type { Level, Look, Product, Thing } from '../../shared/types.js';
import { isShelf, isTier, LEVELS, LOOKS } from '../../shared/types.js';
import { api } from '../api.js';
import { CurrencySelect } from '../currency.js';
import { useDefaultName } from '../default-name.js';
import { ask, Dialog, useContent } from '../dialog.js';
import { HolderNotice, isTouch, ThingPicker } from '../finder.js';
import { parsePrice } from '../format.js';
import { useAction, useLoad } from '../hooks.js';
import { rememberLabel } from '../label-follow-up.js';
import { keepPhotos, useLabelPhotos, type ConfirmField, type Proposal, type TakenPhoto } from '../label-photos.js';
import type { ConfirmedLabel } from '../../shared/label-values.js';
import { isUnitNumberOf } from '../../shared/units.js';
import { addLine, linesOf, removeLine } from '../lines.js';
import { MoveQuestion } from '../move-question.js';
import { useLabelOption } from '../printing/label-option.js';
import { printNewLabels } from '../printing/new-label.js';
import { ProductFields, typeOf, typeToSave } from '../product-fields.js';
import { RackSketch } from '../rack.js';
import { randomName } from '../random-name.js';
import { navigate } from '../router.js';
import { Choice, Field, isPlace, Notice, Problem, Section, Stepper, useTitle, Whereabouts } from '../ui.js';
import { forgetUnfinished, Kept, openUnfinished, useKeptDraft } from '../unfinished.js';

export interface Draft {
  version?: string;
  offer: Offer;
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
  identifiers: string;
  assetTag: string;
  barcode: string;
  purchaseDate: string;
  price: string;
  currency: string;
  seller: string;
  quantity: string;
  level: Level;
  look: Look;
  /** How many levels a shelf has. */
  tiers: number;
  /** How many shelves like this one are added at once. */
  shelves: number;
}

const EMPTY: Omit<Draft, 'offer'> = {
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
  identifiers: '',
  assetTag: '',
  barcode: '',
  purchaseDate: '',
  price: '',
  currency: DEFAULT_CURRENCY,
  seller: '',
  quantity: '',
  level: 'plenty',
  look: 'steel',
  tiers: 4,
  shelves: 1,
};

const isFilledIn = (draft: Draft) => Object.entries(EMPTY).some(([key, empty]) => draft[key as keyof Draft] !== empty);

const OFFER_NAMES: Record<Offer, string> = {
  location: 'Location',
  shelf: 'Shelf',
  'stationary bin': 'Stationary bin',
  'portable bin': 'Portable bin',
  asset: 'Asset',
  consumable: 'Consumable',
};

const LOOK_NAMES: Record<Look, string> = { steel: 'Steel rack', wire: 'Wire shelf' };

const isPlaceOffer = (offer: Offer) => isPlace(OFFERS[offer]);

const DESCRIPTION: readonly ConfirmField[] = ['name', 'description', 'kind'];
const CONFIRMED: Partial<Record<Draft['offer'], readonly ConfirmField[]>> = {
  asset: [...DESCRIPTION, 'product', 'serialNumber', 'partNumber', 'vendor', 'model', 'identifier', 'seller', 'purchaseDate', 'price'],
  consumable: [...DESCRIPTION, 'barcode', 'quantity'],
};

/** Puts a confirmed value into the form, or takes it out if it is still there. */
function applyProposal(draft: Draft, { field, value, product }: Proposal, isWanted: boolean): Draft {
  switch (field) {
    case 'product':
      if (!isWanted) return { ...draft, product: null };
      return { ...draft, product: product! };
    case 'kind':
      return { ...draft, offer: isWanted ? 'consumable' : 'asset' };
    case 'partNumber':
    case 'identifier': {
      const key = field === 'partNumber' ? 'partNumbers' : 'identifiers';
      return { ...draft, [key]: (isWanted ? addLine : removeLine)(draft[key], value) };
    }
    case 'name': {
      const next = isWanted ? value : '';
      return {
        ...draft,
        readName: isWanted || draft.readName === value ? next : draft.readName,
        typeName: isWanted || draft.typeName === value ? next : draft.typeName,
      };
    }
    default:
      return isWanted || draft[field] === value ? { ...draft, [field]: isWanted ? value : '' } : draft;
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

function toPatch(draft: Draft, portable: boolean, saved?: Thing): NamedPatch {
  const { type } = OFFERS[draft.offer];
  const quantity = draft.quantity.trim() === '' ? null : Math.max(0, Math.round(Number(draft.quantity)) || 0);
  const shared = { type, name: nameOf(draft, saved), description: draft.description, version: draft.version };
  if (draft.offer === 'shelf') return { ...shared, portable, look: draft.look, tiers: draft.tiers, shelves: draft.shelves };
  if (type === 'location' || type === 'bin') return { ...shared, elevation: draft.elevation, portable };
  if (type === 'consumable') {
    return { ...shared, barcode: draft.barcode, quantity, level: quantity === null ? draft.level : null };
  }
  return {
    ...shared,
    elevation: draft.elevation,
    holdsThings: draft.holdsThings,
    product: typeToSave(draft),
    identifiers: linesOf(draft.identifiers),
    serialNumber: draft.serialNumber,
    assetTag: draft.assetTag,
    purchaseDate: draft.purchaseDate || null,
    priceCents: parsePrice(draft.price, draft.currency),
    currency: draft.currency,
    seller: draft.seller,
  };
}

/** `shelves` is there only for a shelf, and says how many to add. */
type NamedPatch = ThingPatch & { name: string; shelves?: number };

interface FormProps {
  /** The thing that is edited. */
  saved?: Thing;
  initial: Draft;
  offers: readonly Offer[];
  portable?: boolean;
  /** Something is inside, so it cannot stop holding things. */
  isHolding?: boolean;
  submit: string;
  /** Offers a random name for a bin, and to print the label. */
  isNew?: boolean;
  /** `print` is the length of the label to print, or null for none. */
  onSave: (
    patch: NamedPatch,
    photos: TakenPhoto[],
    label: ConfirmedLabel,
    print: LabelLength | null,
  ) => Promise<unknown>;
  /** More buttons next to the one that saves. */
  children?: ComponentChildren;
}

function RandomName({ current, onName }: { current: string; onName: (name: string) => void }) {
  const taken = useRef<string[] | null>(null);
  const { error, run } = useAction();
  const choose = () =>
    run(async () => {
      taken.current ??= (await api.overview()).places.map(({ name }) => name);
      onName(randomName([...taken.current, current]));
    });
  return (
    <>
      <button type="button" onClick={choose}>
        Random name
      </button>
      <Problem text={error} />
    </>
  );
}

/** What is asked about a shelf only. */
function ShelfFields({ draft, names, isNew, portable, onChange }: ShelfFieldsProps) {
  const last = names.at(-1);
  return (
    <>
      <div class="field">
        <span>How many levels?</span>
        <Stepper label="levels" most={MAX_TIERS} value={draft.tiers} onChange={(tiers) => onChange({ tiers })} />
        {!isNew && <small>New ones go on top. To take some away, clear the highest ones first.</small>}
      </div>
      {isNew && (
        <div class="field">
          <span>How many shelves like this?</span>
          <Stepper label="shelves" most={MAX_SHELVES} value={draft.shelves} onChange={(shelves) => onChange({ shelves })} />
          {draft.shelves > 1 && (
            <small>
              {!last ? 'Each is called by its code.' : names.length > 3 ? `${names[0]} to ${last}` : names.join(', ')}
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
            <RackSketch look={look} portable={portable} />
            {LOOK_NAMES[look]}
          </>,
        ])}
        onChange={(look) => onChange({ look })}
      />
    </>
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

function ThingForm({ saved, initial, offers, portable: initiallyPortable, isHolding = false, submit, isNew = false, onSave, children }: FormProps) {
  const [draft, setDraft] = useKeptDraft('thing', initial);
  const [portable, setPortable] = useKeptDraft('portable', initiallyPortable ?? OFFERS[initial.offer].portable);
  const { busy, error, run } = useAction();
  const { type } = OFFERS[draft.offer];
  const label = useLabelPhotos({
    fields: CONFIRMED[draft.offer] ?? [],
    onDecide: (proposal, isWanted) => setDraft((before) => applyProposal(before, proposal, isWanted)),
    submit,
  });
  useContent({ isUnsaved: label.hasPhotos || isFilledIn(draft), isSending: busy });
  const chosen = type === 'asset' ? typeOf(draft) : null;
  const isRack = draft.offer === 'shelf';
  const isLevel = saved !== undefined && isTier(saved);
  const { code, unnamed } = useDefaultName(type, chosen, saved?.code, saved?.tier ?? (isRack ? 0 : null));
  const shownName = nameOf(draft, saved);
  const name = shownName.trim();
  const { data: taken } = useLoad(
    async () => (isNew && isRack ? (await api.overview()).places.filter(isPlace).map(({ name }) => name) : []),
    [isNew && isRack],
  );
  const names = isRack ? numberedNames(name, draft.shelves, taken ?? []) : [name];
  const print = useLabelOption(
    { type, code, name: names[0] || unnamed, assetTag: type === 'asset' ? draft.assetTag : '' },
    isRack ? draft.shelves * (draft.tiers + 1) : 1,
  );

  const input = (key: Exclude<keyof Draft, 'product' | 'holdsThings' | 'isNameTyped' | 'tiers' | 'shelves'>, attributes: Record<string, unknown> = {}) => (
    <input
      type="text"
      autocomplete="off"
      {...attributes}
      value={draft[key]}
      onInput={(event) => setDraft({ ...draft, [key]: event.currentTarget.value })}
    />
  );
  const chooseOffer = (offer: Offer) => {
    setDraft({ ...draft, offer });
    setPortable(OFFERS[offer].portable);
  };

  return (
    <form
      class="form"
      onKeyDown={(event) => {
        // A scanner presses Enter after the serial number, before anyone has said what this is.
        const isInField = event.target instanceof HTMLInputElement && event.target.type !== 'file';
        if (event.key === 'Enter' && isInField && isNew && !name && !chosen) event.preventDefault();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void run(() => onSave(toPatch(draft, portable, saved), label.photos, label.confirmed, isNew ? print.length : null));
      }}
    >
      {offers.length > 1 && (
        <Choice
          label="What is it?"
          value={draft.offer}
          options={offers.map((offer) => [offer, OFFER_NAMES[offer]] as const)}
          onChange={chooseOffer}
        />
      )}
      {!isPlaceOffer(draft.offer) && label.panel}
      <div class="beside">
        <Field label="Name">
          <input
            type="text"
            name="name"
            autocomplete="off"
            enterkeyhint="done"
            placeholder={unnamed}
            value={shownName}
            onInput={(event) =>
              setDraft({
                ...draft,
                name: event.currentTarget.value,
                isNameTyped: saved !== undefined,
                ...(type !== 'asset' && { readName: '' }),
              })
            }
          />
        </Field>
        {isNew && type === 'bin' && !isRack && (
          <RandomName current={draft.name} onName={(name) => setDraft((before) => ({ ...before, name }))} />
        )}
      </div>

      {isRack && <ShelfFields draft={draft} names={names} isNew={isNew} portable={portable} onChange={(change) => setDraft({ ...draft, ...change })} />}
      {isPlaceOffer(draft.offer) && !isLevel && (
        <Choice
          label={isRack ? 'Is it on wheels?' : 'Does it move?'}
          value={portable ? 'portable' : 'stationary'}
          options={[
            ['stationary', isRack ? 'No' : 'Stationary'],
            ['portable', isRack ? 'Yes' : 'Portable'],
          ]}
          onChange={(value) => setPortable(value === 'portable')}
        />
      )}
      {type === 'consumable' && (
        <>
          <Field label="Quantity" hint="Leave empty to track plenty, low or out instead.">
            {input('quantity', { inputMode: 'numeric', pattern: '[0-9]*' })}
          </Field>
          {draft.quantity.trim() === '' && (
            <Choice
              label="How much is left?"
              value={draft.level}
              options={LEVELS.map((level) => [level, level[0]!.toUpperCase() + level.slice(1)] as const)}
              onChange={(level) => setDraft({ ...draft, level })}
            />
          )}
          <Field label="Barcode">{input('barcode')}</Field>
        </>
      )}
      {type === 'asset' && (
        <>
          <Field label="Serial number">{input('serialNumber', { autocapitalize: 'characters', spellcheck: false })}</Field>
          <Field label="Other numbers of this unit" hint="One per line, such as a second serial number or a MAC address. Each of them finds it.">
            <textarea
              rows={Math.max(1, linesOf(draft.identifiers).length)}
              spellcheck={false}
              value={draft.identifiers}
              onInput={(event) => setDraft({ ...draft, identifiers: event.currentTarget.value })}
            />
          </Field>
          <ProductFields draft={draft} onChange={(change) => setDraft({ ...draft, ...change })} />
          <Field label="Asset tag" hint="Only if it has its own tag. The label always shows its code.">
            {input('assetTag', { autocapitalize: 'characters', spellcheck: false })}
          </Field>
          <div class="pair">
            <Field label="Bought on">{input('purchaseDate', { type: 'date' })}</Field>
            <div class="money">
              <Field label="Price">{input('price', { inputMode: 'decimal', placeholder: '0.00' })}</Field>
              <CurrencySelect value={draft.currency} onChange={(currency) => setDraft({ ...draft, currency })} />
            </div>
          </div>
          <Field label="Seller">{input('seller')}</Field>
        </>
      )}
      {type !== 'consumable' && type !== 'location' && !isRack && !isLevel && (
        <Field label="Rack position" hint="Such as U20, for a shelf or something mounted in a rack.">
          {input('elevation')}
        </Field>
      )}
      {type === 'asset' && (
        <div class="ticks">
          <label>
            <input
              type="checkbox"
              checked={draft.holdsThings}
              disabled={isHolding && draft.holdsThings}
              onChange={() => setDraft({ ...draft, holdsThings: !draft.holdsThings })}
            />
            <span>
              Other things can go inside
              <small>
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
      {isNew && print.panel}
      <Problem text={error} reveal />
      <div class="buttons sticky">
        {children}
        <button type="submit" class="primary wide" disabled={busy}>
          {submit}
        </button>
      </div>
    </form>
  );
}

/** Different makers can use the same short serial number, so this asks and does not refuse. */
async function isMeantToBeAnother({ serialNumber, identifiers = [] }: ThingPatch): Promise<boolean> {
  for (const number of [serialNumber ?? '', ...identifiers]) {
    if (!number.trim()) continue;
    const taken = (await api.scan(number)).find((thing) => isUnitNumberOf(number, thing));
    if (!taken) continue;
    const note = `${taken.name} (${taken.code}) already has the number ${number}.`;
    return ask({ question: 'Add another thing with the same number?', note, yes: 'Add another', isHarmless: true });
  }
  return true;
}

interface AddProps {
  parent: Thing | null;
  /** The page behind the form is about this place, so there is nothing to choose. */
  isPlaceSettled?: boolean;
  offer: string | null;
  serialNumber?: string;
  /** Several shelves can be added at once. Their levels are not in the list. */
  onAdded: (things: Thing[]) => void;
  children?: ComponentChildren;
}

function AddForm({ parent, isPlaceSettled = false, offer, serialNumber = '', onAdded, children }: AddProps) {
  const [requestId] = useKeptDraft('addRequest', crypto.randomUUID());
  const checked = useRef<string>(undefined);
  const [place, setPlace] = useKeptDraft<Thing | undefined>('place', undefined);
  const [choosing, setChoosing] = useState(false);
  // Nothing stands on a shelf itself, so its level is still to be chosen.
  const isSettled = isPlaceSettled && !(parent && isShelf(parent));
  const target = isSettled ? parent : (place ?? parent);
  const offers = offeredTypes(target);
  const wanted = offers.find((name) => name === offer) ?? 'asset';
  const values = useContext(Kept);
  const draft = values?.get('thing') as Draft | undefined;
  if (draft && !offers.includes(draft.offer)) {
    values!.set('thing', { ...draft, offer: wanted });
    values!.set('portable', OFFERS[wanted].portable);
  }

  return (
    <>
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
            <Whereabouts thing={{ ...target, path: [...target.path, target] }} />
            {!choosing && <HolderNotice holder={target} onAllowed={setPlace} onLevel={setPlace} />}
          </>
        ) : (
          <p class="path">No place chosen. A location, a shelf or a bin can stand on its own.</p>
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
        key={offers.join()}
        initial={{ ...EMPTY, serialNumber, offer: wanted }}
        offers={offers}
        submit="Add"
        isNew
        onSave={async ({ shelves, ...patch }, photos, label, print) => {
          const into = target?.code ?? null;
          if (shelves !== undefined) {
            const { name, description = '', portable = false, look = 'steel', tiers = 1 } = patch;
            const input = { name, description, portable, look, tiers, count: shelves, parent: into };
            const added = await api.createShelves(input, requestId);
            if (print) void printNewLabels(added, print);
            onAdded(added.filter(isShelf));
            return;
          }
          const numbers = JSON.stringify([patch.serialNumber, patch.identifiers]);
          if (checked.current !== numbers && !(await isMeantToBeAnother(patch))) return;
          checked.current = numbers;
          const created = await api.create({ ...patch, parent: into }, requestId);
          if (print) void printNewLabels([created], print);
          rememberLabel(created.code, label);
          await keepPhotos(created.code, photos);
          onAdded([created]);
        }}
      >
        {children}
      </ThingForm>
    </>
  );
}

const isWorthKeeping = (values: ReadonlyMap<string, unknown>) => {
  const draft = values.get('thing') as Draft | undefined;
  const photos = (values.get('photos') ?? []) as TakenPhoto[];
  return photos.length > 0 || (draft !== undefined && isFilledIn(draft));
};

/** Pressing another tab by mistake loses nothing. The next visit goes on with what was filled in. */
export function NewPage({ parent, offer }: { parent: string | null; offer: string | null }) {
  useTitle('Add');
  const { data, error } = useLoad(async () => (parent ? (await api.detail(parent)).thing : null), [parent]);
  const [{ values, isContinued }, setUnfinished] = useState(() => openUnfinished(location.search, isWorthKeeping));
  const [round, setRound] = useState(0);
  const startOver = () => {
    forgetUnfinished();
    setUnfinished(openUnfinished(location.search, isWorthKeeping));
    setRound(round + 1);
  };
  if (data === undefined) return <main>{error && <Problem text={error} />}</main>;
  return (
    <main>
      <h1>Add something</h1>
      {isContinued && (
        <Notice tone="good">
          <p>You filled this in before and did not save it.</p>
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
          serialNumber={new URLSearchParams(location.search).get('serial') ?? ''}
          onAdded={([first, ...more]) => {
            forgetUnfinished();
            navigate(more.length === 0 ? `/${first!.code}` : first!.parent ? `/${first!.parent}` : '/places', { replace: true });
          }}
        />
      </Kept.Provider>
    </main>
  );
}

interface AddDialogProps extends Pick<AddProps, 'offer' | 'onAdded'> {
  /** Where the new thing goes, or null to leave that to the person. */
  into: Thing | null;
  onClose: () => void;
}

/** Adds a thing without leaving the page. */
export function AddDialog({ into, offer, onAdded, onClose }: AddDialogProps) {
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isTouch()) form.current?.querySelector<HTMLInputElement>('input[name=name]')?.focus();
  }, []);
  return (
    <Dialog title="New item" focusNothing onClose={onClose}>
      {(close, finish, isSending) => (
        <div ref={form}>
          <AddForm
            parent={into}
            isPlaceSettled={into !== null}
            offer={offer}
            onAdded={(things) => {
              onAdded(things);
              finish();
            }}
          >
            <button type="button" disabled={isSending} onClick={close}>
              Cancel
            </button>
          </AddForm>
        </div>
      )}
    </Dialog>
  );
}

function toDraft(thing: Thing, contents: Thing[]): Draft {
  const offer = isShelf(thing) ? 'shelf' : isPlace(thing) ? (thing.type === 'location' ? 'location' : 'portable bin') : thing.type;
  return {
    offer: offer as Offer,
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
    identifiers: thing.identifiers.join('\n'),
    assetTag: thing.assetTag,
    barcode: thing.barcode,
    purchaseDate: thing.purchaseDate ?? '',
    price: moneyText(thing.priceCents, thing.currency),
    currency: thing.currency,
    seller: thing.seller,
    quantity: thing.quantity === null ? '' : String(thing.quantity),
    level: thing.level ?? 'plenty',
    look: thing.look ?? 'steel',
    tiers: Math.max(1, contents.filter(isTier).length),
    shelves: 1,
  };
}

export function EditPage({ code }: { code: string }) {
  const { data, error } = useLoad(() => api.detail(code), [code]);
  const [choosing, setChoosing] = useState(false);
  const [asked, setAsked] = useState<Thing | null>();
  const { busy, error: actionError, run } = useAction();
  const thing = data?.thing;
  useTitle(`Edit ${thing?.name ?? code}`);
  if (!thing) return <main>{error && <Problem text={error} />}</main>;

  const moveTo = (to: Thing | null) =>
    run(async () => {
      await api.move(code, confirmedMove(thing, to));
      navigate(`/${code}`);
    });
  const choose = (to: Thing | null) => moveQuestion(thing, to) ? setAsked(to) : moveTo(to);
  const remove = async () => {
    const note = isShelf(thing) ? 'Its levels are deleted too.' : 'Its photos and receipts are deleted too.';
    if (!(await ask({ question: `Delete ${thing.name}?`, note, yes: 'Delete' }))) return;
    void run(async () => {
      await api.remove(code, data.deleteVersion);
      navigate(thing.parent ? `/${thing.parent}` : '/', { replace: true });
    });
  };

  return (
    <main>
      <h1>Edit {thing.name}</h1>
      <ThingForm
        saved={thing}
        initial={{ ...toDraft(thing, data.contents), version: data.version }}
        offers={isPlace(thing) ? [] : ['asset', 'consumable']}
        portable={thing.portable}
        isHolding={thing.contentCount > 0}
        submit="Save"
        onSave={async ({ holdsThings, shelves: _, ...patch }, photos, label) => {
          // Someone may have allowed it elsewhere since this form was opened.
          await api.update(code, holdsThings === thing.holdsThings ? patch : { ...patch, holdsThings });
          rememberLabel(code, label);
          await keepPhotos(code, photos);
          navigate(`/${code}`, { replace: true });
        }}
      />
      <Problem text={actionError} />
      {isTier(thing) && (
        <Section title="Where it is">
          <Whereabouts thing={thing} links />
          <p>
            It stays in its shelf. <a href={`/${thing.parent}/edit`}>Edit the shelf</a> to change how many levels it has.
          </p>
        </Section>
      )}
      {isPlace(thing) && !isTier(thing) && (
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
      {!isTier(thing) && (
        <Section title="Delete">
          <p>For mistakes. If you sold it or threw it out, record that on its page instead.</p>
          <button type="button" class="danger" disabled={busy || thing.contentCount > 0} onClick={remove}>
            Delete {thing.name}
          </button>
          {thing.contentCount > 0 && <p>Move everything out of it first.</p>}
        </Section>
      )}
    </main>
  );
}
