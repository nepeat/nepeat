import { useState } from 'preact/hooks';
import { holderProblem } from '../../shared/move.js';
import { offeredTypes, OFFERS, type Offer } from '../../shared/tree.js';
import type { ThingPatch } from '../../shared/inputs.js';
import type { Level, Thing } from '../../shared/types.js';
import { LEVELS } from '../../shared/types.js';
import { api } from '../api.js';
import { placeProblem, ThingPicker } from '../finder.js';
import { parsePrice } from '../format.js';
import { useAction, useLoad } from '../hooks.js';
import { keepPhotos, usePhotoFill, type TakenPhoto } from '../photo-fill.js';
import { navigate } from '../router.js';
import { Choice, Field, isPlace, Problem, Section, useTitle, Whereabouts } from '../ui.js';

export interface Draft {
  offer: Offer;
  name: string;
  description: string;
  elevation: string;
  serialNumber: string;
  assetTag: string;
  barcode: string;
  purchaseDate: string;
  price: string;
  seller: string;
  quantity: string;
  level: Level;
}

const EMPTY: Omit<Draft, 'offer'> = {
  name: '',
  description: '',
  elevation: '',
  serialNumber: '',
  assetTag: '',
  barcode: '',
  purchaseDate: '',
  price: '',
  seller: '',
  quantity: '',
  level: 'plenty',
};

const OFFER_NAMES: Record<Offer, string> = {
  location: 'Location',
  'stationary bin': 'Stationary bin',
  'portable bin': 'Portable bin',
  asset: 'Asset',
  consumable: 'Consumable',
};

const isPlaceOffer = (offer: Offer) => isPlace(OFFERS[offer]);

function toPatch(draft: Draft, portable: boolean): ThingPatch & { name: string } {
  const { type } = OFFERS[draft.offer];
  const quantity = draft.quantity.trim() === '' ? null : Math.max(0, Math.round(Number(draft.quantity)) || 0);
  const shared = { type, name: draft.name, description: draft.description };
  if (type === 'location' || type === 'bin') return { ...shared, elevation: draft.elevation, portable };
  if (type === 'consumable') {
    return { ...shared, barcode: draft.barcode, quantity, level: quantity === null ? draft.level : null };
  }
  return {
    ...shared,
    elevation: draft.elevation,
    serialNumber: draft.serialNumber,
    assetTag: draft.assetTag,
    purchaseDate: draft.purchaseDate || null,
    priceCents: parsePrice(draft.price),
    seller: draft.seller,
  };
}

interface FormProps {
  initial: Draft;
  offers: readonly Offer[];
  portable?: boolean;
  isNew?: boolean;
  typeIsOpen?: boolean;
  submit: string;
  onSave: (patch: ThingPatch & { name: string }, photos: TakenPhoto[]) => Promise<unknown>;
}

function ThingForm({ initial, offers, portable: initiallyPortable, isNew, typeIsOpen, submit, onSave }: FormProps) {
  const [draft, setDraft] = useState(initial);
  const [typeChosen, setTypeChosen] = useState(!typeIsOpen);
  const [portable, setPortable] = useState(initiallyPortable ?? OFFERS[initial.offer].portable);
  const { busy, error, run } = useAction();
  const { type } = OFFERS[draft.offer];
  const fill = usePhotoFill({
    draft,
    setDraft,
    canSetType: !typeChosen,
    canSetQuantity: Boolean(isNew) && draft.level === initial.level,
    submit,
  });

  const input = (key: keyof Draft, attributes: Record<string, unknown> = {}) => (
    <>
      <input
        type="text"
        autocomplete="off"
        {...attributes}
        value={draft[key]}
        onInput={(event) => setDraft({ ...draft, [key]: event.currentTarget.value })}
      />
      {fill.note(key)}
    </>
  );
  const chooseOffer = (offer: Offer) => {
    setTypeChosen(true);
    setDraft({ ...draft, offer });
    setPortable(OFFERS[offer].portable);
  };

  return (
    <form
      class="form"
      onSubmit={(event) => {
        event.preventDefault();
        void run(() => onSave(toPatch(draft, portable), fill.photos));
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
      {fill.typeNote}
      {!isPlaceOffer(draft.offer) && fill.panel}
      <Field label="Name">{input('name', { required: true, enterkeyhint: 'done' })}</Field>

      {isPlaceOffer(draft.offer) && (
        <Choice
          label="Does it move?"
          value={portable ? 'portable' : 'stationary'}
          options={[
            ['stationary', 'Stationary'],
            ['portable', 'Portable'],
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
          <Field label="Asset tag" hint="Only if it has its own tag. The label always shows its code.">
            {input('assetTag', { autocapitalize: 'characters', spellcheck: false })}
          </Field>
          <div class="pair">
            <Field label="Bought on">{input('purchaseDate', { type: 'date' })}</Field>
            <Field label="Price">{input('price', { inputMode: 'decimal', placeholder: '0.00' })}</Field>
          </div>
          <Field label="Seller">{input('seller')}</Field>
        </>
      )}
      {type !== 'consumable' && type !== 'location' && (
        <Field label="Rack position" hint="Such as U20, for a shelf or something mounted in a rack.">
          {input('elevation')}
        </Field>
      )}
      <Field label="Description">
        <textarea
          rows={3}
          value={draft.description}
          onInput={(event) => setDraft({ ...draft, description: event.currentTarget.value })}
        />
        {fill.note('description')}
      </Field>
      <Problem text={error} />
      <div class="buttons sticky">
        <button type="submit" class="primary wide" disabled={busy || !draft.name.trim()}>
          {submit}
        </button>
      </div>
    </form>
  );
}

export function NewPage({ parent, offer }: { parent: string | null; offer: string | null }) {
  useTitle('Add');
  const { data, error } = useLoad(async () => (parent ? (await api.detail(parent)).thing : null), [parent]);
  const [place, setPlace] = useState<Thing>();
  const [choosing, setChoosing] = useState(false);
  if (data === undefined) return <main>{error && <Problem text={error} />}</main>;

  const target = place ?? data;
  const offers = offeredTypes(target);
  const wanted = offers.find((name) => name === offer);
  const serialNumber = new URLSearchParams(location.search).get('serial') ?? '';

  return (
    <main>
      <h1>Add something</h1>
      <Section
        title="Where"
        action={
          <button type="button" class="link" onClick={() => setChoosing(!choosing)}>
            {choosing ? 'Cancel' : 'Change'}
          </button>
        }
      >
        {target ? (
          <Whereabouts thing={{ ...target, path: [...target.path, target] }} />
        ) : (
          <p class="path">No place chosen. A location or bin goes to the top level.</p>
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
        initial={{ ...EMPTY, serialNumber, offer: wanted ?? 'asset' }}
        offers={offers}
        isNew
        typeIsOpen={!wanted}
        submit="Add"
        onSave={async (patch, photos) => {
          const created = await api.create({ ...patch, parent: target?.code ?? null });
          await keepPhotos(created.code, photos);
          navigate(`/${created.code}`, { replace: true });
        }}
      />
    </main>
  );
}

function toDraft(thing: Thing): Draft {
  const offer = isPlace(thing) ? (thing.type === 'location' ? 'location' : 'portable bin') : thing.type;
  return {
    offer: offer as Offer,
    name: thing.name,
    description: thing.description,
    elevation: thing.elevation,
    serialNumber: thing.serialNumber,
    assetTag: thing.assetTag,
    barcode: thing.barcode,
    purchaseDate: thing.purchaseDate ?? '',
    price: thing.priceCents === null ? '' : (thing.priceCents / 100).toFixed(2),
    seller: thing.seller,
    quantity: thing.quantity === null ? '' : String(thing.quantity),
    level: thing.level ?? 'plenty',
  };
}

export function EditPage({ code }: { code: string }) {
  const { data, error } = useLoad(() => api.detail(code), [code]);
  const [choosing, setChoosing] = useState(false);
  const { busy, error: actionError, run } = useAction();
  const thing = data?.thing;
  useTitle(`Edit ${thing?.name ?? code}`);
  if (!thing) return <main>{error && <Problem text={error} />}</main>;

  const moveTo = (to: string | null) =>
    run(async () => {
      await api.move(code, { to, moveStationary: true });
      navigate(`/${code}`);
    });
  const remove = () => {
    if (!confirm(`Delete ${thing.name}? Its photos and receipts are deleted too.`)) return;
    void run(async () => {
      await api.remove(code);
      navigate(thing.parent ? `/${thing.parent}` : '/', { replace: true });
    });
  };

  return (
    <main>
      <h1>Edit {thing.name}</h1>
      <ThingForm
        initial={toDraft(thing)}
        offers={isPlace(thing) ? [] : ['asset', 'consumable']}
        portable={thing.portable}
        submit="Save"
        onSave={async (patch, photos) => {
          await api.update(code, patch);
          await keepPhotos(code, photos);
          navigate(`/${code}`, { replace: true });
        }}
      />
      <Problem text={actionError} />
      {isPlace(thing) && (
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
                <button type="button" class="wide" disabled={busy} onClick={() => moveTo(null)}>
                  Move to the top level
                </button>
              )}
              <ThingPicker
                places
                label="Code or name of the place"
                check={(place) => placeProblem(thing, place)}
                onPick={(place) => moveTo(place.code)}
              />
            </>
          )}
        </Section>
      )}
      <Section title="Delete">
        <p>For mistakes. If you sold it or threw it out, record that on its page instead.</p>
        <button type="button" class="danger" disabled={busy || thing.contentCount > 0} onClick={remove}>
          Delete {thing.name}
        </button>
        {thing.contentCount > 0 && <p>Move everything out of it first.</p>}
      </Section>
    </main>
  );
}
