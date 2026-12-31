import { useStore } from '@aislop/frontend/store';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { asin, isFnsku, isGtin, pieceLabel, retailKey } from '../../shared/amazon.js';
import { isProductCode } from '../../shared/label-rules.js';
import { holderProblem } from '../../shared/move.js';
import { defaultName, MAX_NAME, tagged } from '../../shared/names.js';
import { retailNumbers, type OrderLine, type ReceiveInput } from '../../shared/orders.js';
import { isSame } from '../../shared/codes.js';
import type { Product, Thing } from '../../shared/types.js';
import { isUnitNumberOf, plainNumber, serialToStore } from '../../shared/units.js';
import { api } from '../api.js';
import { Dialog } from '../dialog.js';
import { useFactoryFields } from '../factory-login.js';
import { HolderNotice, isTouch, ThingPicker } from '../finder.js';
import { describeSerial } from '../format.js';
import { useLabelPhotos, type ConfirmField, type Proposal, type TakenPhoto } from '../label-photos.js';
import { decideLine, linesOf } from '../lines.js';
import { ProductFields, typeOf, typeToSave } from '../product-fields.js';
import { busy as isBusy, createReceipt, type Receipt } from '../receive-order.js';
import { own, queries, useOwn, useServer } from '../server.js';
import { navigate } from '../router.js';
import { ScanPanel } from '../scanner.js';
import { useStowPlace } from '../stow-place.js';
import { arrival, Arrived, Choice, Field, Name, Names, Notice, PendingPage, PickerEntry, Problem, Section, Stepper, ThingRow, tick, useTitle, Whereabouts } from '../ui.js';

interface PageProps {
  id: number;
  lineId: number;
  place: string | null;
}

/** Turns what is expected into things in the house. It can be left at any time and continued later. */
export function ReceivePage({ id, lineId, place: address }: PageProps) {
  const [chain] = useState(() => createReceipt(id, lineId));
  const state = useStore(chain.store);
  const { draft, choosing, step } = state;
  const place = address ?? draft.place;
  const { data: order, error, loadAnew } = useServer(queries.orderToReceive(id, chain.visit, chain.pending));
  const { data: holder, error: placeError } = useOwn(own(['place', place], () => api.detail(place!)), 'asked', place ?? false);
  useLayoutEffect(() => chain.leave, [chain]);
  useLayoutEffect(() => chain.reconcile(order?.request, order?.receipt), [order, step]);
  useLayoutEffect(() => {
    if (address && address !== draft.place) chain.edit({ place: address });
  }, [address]);
  // The form of the unit stays while another place is loaded.
  const into = place ? holder?.thing : undefined;
  const line = order?.lines.find((line) => line.id === lineId);
  const title = line?.product?.name ?? line?.description ?? 'Receive';
  useTitle(`Receive ${title}`);
  if (!order || !line) {
    return <PendingPage error={error ?? (order && 'That line is not on this order.')} />;
  }

  const type = line.arrivals[0]?.type ?? draft.chosen ?? 'asset';
  const done = state.done.flatMap(({ id, booking }) => {
    const thing = line.arrivals.find((one) => one.id === id);
    if (!thing) return [];
    const note = booking === 'link' ? 'Was already here' : booking === 'asset' ? describeSerial(thing) : `${booking} added`;
    return [{ thing, note }];
  });
  const destination = into && isSame(into.id, place) ? into : null;
  const shared = {
    chain, state, line, into: choosing ? null : destination, suggested: title.slice(0, MAX_NAME),
    save: chain.save.bind(null, { basis: order.deleteVersion!, reload: loadAnew, arrivals: line.arrivals }),
  };
  return (
    <main>
      <p class="eyebrow">Receiving</p>
      <h1>{title}</h1>
      <p class="title-line">
        <Arrived received={line.received} quantity={line.quantity} />
        <a href={`/orders/${id}`}>Back to the order</a>
      </p>
      {error && step !== 'refreshing' && (
        <>
          <Problem text={error} />
          <button type="button" onClick={() => void loadAnew()}>Refresh the order</button>
        </>
      )}
      {step === 'refreshing' ? (
        <p role="status">Updating the order…</p>
      ) : error && step !== 'failed' ? null : line.received >= line.quantity ? (
        <Notice tone="good">Everything on this line has arrived.</Notice>
      ) : (
        <fieldset disabled={isBusy(state) || !!error} style={{ display: 'contents' }}>
          {line.arrivals.length === 0 && (
            <Choice
              label="What are they?"
              value={type}
              options={[
                ['asset', 'Assets, one by one'],
                ['consumable', 'A consumable'],
              ]}
              onChange={(chosen) => chain.edit({ chosen })}
            />
          )}
          <Where id={id} lineId={lineId} into={destination} choosing={choosing} onChoose={chain.choose} />
          <Problem text={placeError} />
          <fieldset disabled={choosing} style={{ display: 'contents' }}>
            {type === 'consumable' ? <Supply key={draft.request} {...shared} placeError={placeError} /> : into && <Unit key={draft.request} {...shared} />}
          </fieldset>
        </fieldset>
      )}
      {step !== 'refreshing' && !error && done.length > 0 && (
        <Section
          title={`Received just now (${done.length})`}
          action={<a href={`/labels?codes=${done.map(({ thing }) => thing.code).join(',')}`}>Print labels</a>}
        >
          <ul class="arrivals">
            {done.map(({ thing, note }) => (
              <li key={thing.id} class={arrival}>
                <a href={`/${thing.code}`}>
                  <Name of={thing} />
                  <small>{note}</small>
                </a>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </main>
  );
}

interface WhereProps {
  id: number;
  lineId: number;
  into: Thing | null;
  choosing: boolean;
  onChoose: (choosing: boolean) => void;
}

/** The place is part of the address, so a reload keeps it. */
function Where({ id, lineId, into, choosing, onChoose }: WhereProps) {
  const isAsking = choosing || !into;
  return (
    <Section
      title="Where do they go?"
      action={
        into && (
          <button type="button" class="link" onClick={() => onChoose(!choosing)}>
            {choosing ? 'Cancel' : 'Change'}
          </button>
        )
      }
    >
      {into && !choosing && (
        <>
          <Whereabouts thing={{ ...into, path: [...into.path, into] }} />
          <HolderNotice
            holder={into}
            onLevel={(level) => navigate(`/orders/${id}/receive/${lineId}?in=${level.code}`, { replace: true })}
          />
        </>
      )}
      {isAsking && (
        <ThingPicker
          camera
          places
          label="Code or name of the place"
          check={holderProblem}
          onPick={(place) => {
            onChoose(false);
            navigate(`/orders/${id}/receive/${lineId}?in=${place.code}`, { replace: true });
          }}
        />
      )}
    </Section>
  );
}

interface StepProps {
  chain: ReturnType<typeof createReceipt>;
  state: Receipt;
  save: (input: ReceiveInput | { link: string }, another?: boolean, photos?: TakenPhoto[]) => Promise<void>;
  line: OrderLine;
  into: Thing | null;
  suggested: string;
}

interface UnitDraft extends Omit<Receipt['draft']['unit'], 'productId'> {
  product: Product | null;
}

const UNIT_FIELDS: readonly ConfirmField[] = ['serialNumber', 'assetTag', 'identifier'];
const TYPE_FIELDS: readonly ConfirmField[] = ['product', 'name', 'vendor', 'model', 'partNumber'];

/** What a confirmed value would replace. Null when a type is chosen, because then the form does not ask for its details. */
function contentOf(draft: UnitDraft, field: ConfirmField): string | null {
  switch (field) {
    case 'identifier':
      return draft.identifiers;
    case 'partNumber':
      return draft.partNumbers;
    case 'serialNumber':
      return draft.serialUnknown ? '' : draft.serialNumber;
    case 'assetTag':
      return draft[field];
    case 'name':
      return draft.product ? null : draft.typeName;
    case 'vendor':
    case 'model':
      return draft.product ? null : draft[field];
  }
  return '';
}

function apply(draft: Receipt['draft']['unit'], { field, value, product, before = '', previousProduct, unknownSerial }: Proposal, isWanted: boolean) {
  switch (field) {
    case 'product':
      if (!isWanted && draft.productId !== product?.id) return draft;
      return { ...draft, productId: (isWanted ? product : previousProduct)?.id ?? null };
    case 'identifier':
      return { ...draft, identifiers: decideLine(draft.identifiers, value, before, isWanted) };
    case 'partNumber':
      return { ...draft, partNumbers: decideLine(draft.partNumbers, value, before, isWanted) };
    case 'serialNumber':
      if (isWanted) return { ...draft, serialNumber: value, serialUnknown: false };
      if (draft.serialNumber !== value || draft.serialUnknown) return draft;
      return { ...draft, serialNumber: unknownSerial ?? before, serialUnknown: unknownSerial !== undefined };
    case 'name':
    case 'assetTag':
    case 'vendor':
    case 'model': {
      const key = field === 'name' ? 'typeName' : field;
      return isWanted || draft[key] === value ? { ...draft, [key]: isWanted ? value : before } : draft;
    }
  }
  return draft;
}

interface ScannedNumbers {
  serialNumber: string[];
  assetTag: string[];
}

/** One asset. The next one starts with a new copy of this. */
function Unit({ chain, state, save, line, into, suggested }: StepProps) {
  const { unit, checkedProduct, name: typed } = state.draft;
  const { productId } = unit;
  const { data: product, error: productError, reload: reloadType } = useOwn(
    own(['type', productId], () => api.product(productId!)), undefined, !line.product && productId ? String(productId) : false,
  );
  const draft = line.product ? { ...unit, product: line.product, partNumbers: '' } : { ...unit, product: product ?? null };
  // Once the type has a name, that says more than the text on the receipt.
  const name = typed ?? (draft.product || draft.typeName.trim() ? '' : suggested);
  const { data: match, error: matchError } = useOwn(own(['match', state.taken], () => api.detail(state.taken!)), undefined, state.taken ?? false);
  const taken = state.taken && match?.thing;
  const [hint, setHint] = useState<string>();
  const [options, setOptions] = useState<ScannedNumbers>();
  const piece = linesOf(draft.identifiers).map(pieceLabel).find(Boolean);
  const field = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const busy = isBusy(state);
  const unnamed = defaultName({ type: 'asset', product: typeOf({ ...draft, name }) });
  const change = ({ product, ...next }: Partial<UnitDraft>) => chain.unit({ ...next, ...(product !== undefined && { productId: product?.id ?? null }) });
  const login = useFactoryFields();
  const label = useLabelPhotos({
    form: 'Receive',
    product: draft.product,
    unknownSerial: draft.serialUnknown ? draft.serialNumber : undefined,
    login,
    fields: line.product ? UNIT_FIELDS : [...UNIT_FIELDS, ...TYPE_FIELDS],
    contentOf: (field) => contentOf(draft, field),
    onDecide: (proposal, isWanted) => chain.unit(apply(chain.store.getState().draft.unit, proposal, isWanted)),
    submit: 'Receive',
    ...(line.product && { needs: ['serialNumber'] as const }),
  });

  useEffect(() => {
    if (!isTouch()) field.current?.focus();
  }, []);

  const fill = (numbers: ScannedNumbers) => {
    if (numbers.serialNumber.length > 1 || numbers.assetTag.length > 1) return setOptions(numbers);
    const [serialNumber] = numbers.serialNumber;
    const [assetTag] = numbers.assetTag;
    change({ ...(serialNumber && { serialNumber }), ...(assetTag && { assetTag }) });
    if (!serialNumber) return setHint(`${assetTag} is the asset tag. Scan the serial number.`);
    root.current?.querySelector<HTMLElement>('.entry button')?.focus();
  };

  function readRetail(code: string, typed = false) {
    const label = pieceLabel(code);
    const product = label?.gtin ?? (isProductCode(code) ? asin(code) ?? code : '');
    if (!label && !product && !isFnsku(code)) return false;
    const known = retailNumbers(line);
    const isKnown = known.some((number) => retailKey(number) === retailKey(product));
    if (typed && !label && isGtin(product) && !isKnown) return false;
    if (typed) change({ serialNumber: '' });
    if (isFnsku(code)) {
      setHint('Amazon stock label (FNSKU). Scan the product barcode or ASIN.');
      return true;
    }
    if (product && !isKnown && known.some((number) => isGtin(number) === isGtin(product))) {
      setHint(`Check the order line. ${product} does not match.`);
      return true;
    }
    if (label && piece && label.identifier !== piece.identifier) {
      setHint('This is a different piece. Finish the first one before scanning another.');
      return true;
    }
    if (product) {
      chain.edit({ checkedProduct: product });
      if (!line.product) change({ partNumbers: decideLine(draft.partNumbers, product, '', true) });
    }
    if (label) {
      change({ identifiers: decideLine(draft.identifiers, label.identifier, '', true) });
    }
    setHint(label && piece ? 'Same piece. Nothing added.' : undefined);
    return true;
  }

  const scanned = async (code: string) => {
    if (readRetail(code)) return;
    setHint(undefined);
    const box = { x: 0, y: 0, width: 0, height: 0 };
    const { findings } = await api.readLabel('detect', [{ text: code, format: '', box }]).catch(() => ({ findings: [] }));
    if (!field.current?.matches(':enabled')) return;
    const values = (field: 'serialNumber' | 'assetTag' | 'partNumber') => findings.flatMap((each) => (each.field === field ? [each.value] : []));
    const serialNumber = values('serialNumber');
    const assetTag = values('assetTag');
    if (!serialNumber.length && !assetTag.length) {
      const parts = [...(line.product?.partNumbers ?? []), ...values('partNumber')];
      if (parts.some((part) => plainNumber(part) === plainNumber(code))) {
        return setHint(`${code} is the part number, which every unit shares. Scan the serial number.`);
      }
      serialNumber.push(code);
    }
    fill({ serialNumber, assetTag });
  };

  const receive = (serialNumber: string, isAnother = false) => {
    if (!into) return chain.fail('Choose a place first.');
    if (label.isReading) return chain.fail('The photo is still being read. Try again in a moment.');
    if (!line.product && productId && !product) return chain.fail('Check the type before receiving.');
    return save({
      as: 'asset', name, parent: into.id, serialNumber, assetTag: draft.assetTag, ...login.patch,
      identifiers: linesOf(draft.identifiers), product: typeToSave({ ...draft, name }),
    }, isAnother, label.photos);
  };

  const isHere = taken && line.arrivals.some(({ id }) => id === taken.id);
  const samePiece = taken && piece && isUnitNumberOf(piece.identifier, taken);
  const multiple = options && (options.serialNumber.length > 1 ? 'serialNumber' : 'assetTag');
  return (
    <div class="unit" ref={root}>
      <h2 class="mt-[1.75rem]">
        Number {line.received + 1} of {line.quantity}
      </h2>
      {label.panel}
      <PickerEntry.Provider
        value={{
          field,
          text: draft.serialNumber,
          onText: (serialNumber) => change({ serialNumber }),
          onEnter: (serialNumber) => {
            if (!readRetail(serialNumber, true)) void receive(serialNumber);
          },
        }}
      >
        {draft.serialUnknown ? (
          <div class="entry">
            <input type="text" aria-label="Serial number" disabled placeholder="Unknown" />
            <button type="button" onClick={() => receive(serialToStore(draft))}>Receive</button>
          </div>
        ) : (
          <ScanPanel label="Serial number" button="Receive" paused={busy || !into || !!options} closeCameraAfter={options} onCode={scanned} />
        )}
      </PickerEntry.Provider>
      {(piece || checkedProduct) && (
        <Notice tone="good">
          {checkedProduct && <p>Product · {checkedProduct}</p>}
          {piece && <p>{piece.gtin ? 'GS1 unit' : 'Amazon Transparency'} · {piece.identifier}</p>}
          {piece && !draft.serialUnknown && !draft.serialNumber && !taken && (
            <button type="button" class="primary" disabled={busy} onClick={() => receive('')}>Receive this piece</button>
          )}
        </Notice>
      )}
      {options && multiple && (
        <Dialog
          key={multiple}
          title={multiple === 'serialNumber' ? 'Choose the serial number' : 'Choose the asset tag'}
          focusNothing
          onClose={() => setOptions(undefined)}
        >
          {(close, finish) => (
            <>
              <div class="buttons">
                {options[multiple].map((value) => (
                  <button
                    key={value}
                    type="button"
                    style={{ overflowWrap: 'anywhere' }}
                    onClick={() => {
                      finish();
                      fill({ ...options, [multiple]: [value] });
                    }}
                  >
                    {value}
                  </button>
                ))}
              </div>
              <div class="buttons sticky">
                <button type="button" onClick={close}>Cancel</button>
              </div>
            </>
          )}
        </Dialog>
      )}
      {hint && <Notice tone="warn">{hint}</Notice>}
      <Problem text={state.error ?? productError ?? matchError} />
      {taken && (
        <Notice tone="warn">
          <p>{samePiece ? isHere ? 'Same piece. Already received.' : 'This piece is already in binventory.'
            : isHere ? 'You have already received this one.' : 'This number is already in binventory. Is it the same thing?'}</p>
          <ul class="rows">
            <ThingRow thing={taken} />
          </ul>
          <div class="buttons">
            {!isHere && (
              <button type="button" class="primary" disabled={busy} onClick={() => save({ link: taken.id })}>
                Yes, link it
              </button>
            )}
            {!samePiece && <button type="button" disabled={busy} onClick={() => receive(serialToStore(draft), true)}>
              No, it is another one
            </button>}
          </div>
        </Notice>
      )}
      <div class="section-head flex-wrap gap-x-2 gap-y-0">
        <button type="button" class="link" disabled={busy || !!piece || draft.serialUnknown || draft.serialNumber !== ''} onClick={() => receive('')}>
          It has no serial number
        </button>
        <label class="serial-unknown flex min-h-touch cursor-pointer items-center gap-2">
          <input type="checkbox" class={tick} checked={draft.serialUnknown} onChange={() => {
            change({ serialUnknown: !draft.serialUnknown });
            setHint(undefined);
          }} />
          Unknown
        </label>
      </div>
      <Field label="Name">
        <input type="text" autocomplete="off" placeholder={unnamed} value={name} onInput={(event) => chain.edit({ name: event.currentTarget.value })} />
      </Field>
      {login.editor(
        <Field label="Asset tag" hint="Optional">
          <input
            type="text"
            autocomplete="off"
            autocapitalize="characters"
            spellcheck={false}
            value={draft.assetTag}
            onInput={(event) => change({ assetTag: event.currentTarget.value })}
          />
        </Field>,
        label.sticker,
      )}
      <Field label="Other numbers of this unit" hint="One per line, such as a MAC address.">
        <textarea
          rows={Math.max(1, linesOf(draft.identifiers).length)}
          spellcheck={false}
          value={draft.identifiers}
          onInput={(event) => change({ identifiers: event.currentTarget.value })}
        />
      </Field>
      {productError && (
        <div class="buttons">
          <button type="button" onClick={reloadType}>Try again</button>
          <button type="button" onClick={() => change({ product: null })}>Clear type</button>
        </div>
      )}
      {!line.product && <ProductFields draft={{ ...draft, name }} onChange={change} />}
    </div>
  );
}

interface AddToProps {
  stock: Thing;
  into: Thing | null;
  quantity: number;
  busy: boolean;
  onAdd: (input: { as: 'restock'; thing: string; quantity: number; to?: string }) => unknown;
  children: ComponentChildren;
}

function AddTo({ stock, into, quantity, busy, onAdd, children }: AddToProps) {
  const { field, to, isChoosing } = useStowPlace(stock, into ?? undefined);
  return (
    <>
      {field}
      <div class="buttons">
        <button
          type="button"
          class="primary"
          disabled={busy || isChoosing}
          onClick={() => onAdd({ as: 'restock', thing: stock.id, quantity, ...(to && { to }) })}
        >
          Add {quantity} to <Name of={stock} />
        </button>
        {children}
      </div>
    </>
  );
}

/** Adds to a consumable that is here, or starts a new one. */
function Supply({ chain, state, save, line, into, suggested, placeError }: StepProps & { placeError: string | undefined }) {
  const name = state.draft.name ?? suggested;
  const opening = !!state.draft.place && !into && !placeError;
  const open = line.quantity - line.received;
  const { amount = open, target = line.arrivals.find(({ type }) => type === 'consumable')?.id } = state.draft;
  const { data: held, error: stockError } = useOwn(own(['stock', target], () => api.detail(target!)), undefined, target ?? false);
  const stock = held?.thing;
  const busy = isBusy(state);
  const quantity = Math.min(amount, open);
  return (
    <>
      <Section title="How many arrived?">
        <Stepper label="amount" value={quantity} onChange={(amount) => chain.edit({ amount })} />
      </Section>
      {target ? (
        <>
          <Problem text={stockError} />
          {stockError && <button type="button" onClick={() => chain.edit({ target: null })}>Add to something else</button>}
          {stock?.id === target && (
            <AddTo key={stock.id} stock={stock} into={into} quantity={quantity} busy={busy} onAdd={save}>
              <button type="button" onClick={() => chain.edit({ target: null })}>
                Add to something else
              </button>
            </AddTo>
          )}
        </>
      ) : (
        <>
          <Section title="Add to one you have">
            <ThingPicker
              camera={!!into || opening}
              paused={busy || opening}
              label="Name, code or barcode"
              check={(thing) => (thing.type === 'consumable' ? null : { text: 'Only a consumable has a quantity.' })}
              onPick={({ id }) => chain.edit({ target: id })}
            />
          </Section>
          <Section title="Or start a new one">
            <Field label="Name">
              <input type="text" autocomplete="off" placeholder={defaultName({ type: 'consumable', product: null })} value={name} onInput={(event) => chain.edit({ name: event.currentTarget.value })} />
            </Field>
            <button
              type="button"
              class="primary wide"
              disabled={busy || !into}
              onClick={() => into && save({ as: 'consumable', name, parent: into.id, quantity })}
            >
              {into ? <Names text={`Add ${quantity} to ${tagged(into)}`} /> : 'Choose a place first'}
            </button>
          </Section>
        </>
      )}
      <Problem text={state.error} />
    </>
  );
}
