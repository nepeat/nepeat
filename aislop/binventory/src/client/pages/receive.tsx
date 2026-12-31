import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { asin, isFnsku, isGtin, pieceLabel, retailKey } from '../../shared/amazon.js';
import { isProductCode } from '../../shared/label-rules.js';
import { holderProblem } from '../../shared/move.js';
import { defaultName, MAX_NAME, tagged } from '../../shared/names.js';
import { retailNumbers, type Order, type OrderLine } from '../../shared/orders.js';
import { isSame } from '../../shared/codes.js';
import type { Product, Reference, Thing } from '../../shared/types.js';
import { isUnitNumberOf, plainNumber, serialToStore, unitKey } from '../../shared/units.js';
import { api } from '../api.js';
import { Dialog } from '../dialog.js';
import { useFactoryFields } from '../factory-login.js';
import { HolderNotice, isTouch, ThingPicker } from '../finder.js';
import { describeSerial } from '../format.js';
import { useAction, useDraft } from '../hooks.js';
import { useReloadLoss } from '../reload.js';
import { keepPhotos, useLabelPhotos, type ConfirmField, type Proposal } from '../label-photos.js';
import { decideLine, linesOf } from '../lines.js';
import { ProductFields, typeOf, typeToSave } from '../product-fields.js';
import { queries, useServer } from '../server.js';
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
export function ReceivePage({ id, lineId, place }: PageProps) {
  // What is received here loads the order again itself, together with an empty form for the next unit.
  const [visit] = useState(() => crypto.randomUUID());
  const { data: order, error, reload } = useServer(queries.orderToReceive(id, visit));
  const { data: holder, error: placeError } = useServer({ ...queries.thing(place ?? ''), enabled: !!place }, true);
  // The form of the unit stays while another place is loaded.
  const into = place ? holder?.thing : undefined;
  const [chosen, setChosen] = useDraft<OrderLine['arrivals'][number]['type'] | undefined>('type', undefined);
  const [name, setName] = useDraft<string | undefined>('name', undefined);
  const [done, setDone] = useState<{ thing: Reference; note: string }[]>([]);
  const [finishing, setFinishing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const action = useAction();
  const line = order?.lines.find((line) => line.id === lineId);
  const title = line?.product?.name ?? line?.description ?? 'Receive';
  useTitle(`Receive ${title}`);
  if (!order || !line) {
    return <PendingPage error={error ?? (order && 'That line is not on this order.')} />;
  }

  const type = line.arrivals[0]?.type ?? chosen ?? 'asset';
  const finish = async (thing: Reference, note: string) => {
    setFinishing(true);
    await reload();
    setDone((before) => [{ thing, note }, ...before.filter((each) => each.thing.id !== thing.id)]);
    setFinishing(false);
  };
  const destination = into && isSame(into.id, place) ? into : null;
  const shared = {
    order, line, into: choosing ? null : destination, action,
    typed: name, suggested: title.slice(0, MAX_NAME), onName: setName, onDone: finish,
  };
  return (
    <main>
      <p class="eyebrow">Receiving</p>
      <h1>{title}</h1>
      <p class="title-line">
        <Arrived received={line.received} quantity={line.quantity} />
        <a href={`/orders/${id}`}>Back to the order</a>
      </p>
      {finishing ? (
        <p role="status">Updating the order…</p>
      ) : error ? (
        <>
          <Problem text={error} />
          <button type="button" onClick={() => void reload()}>Refresh the order</button>
        </>
      ) : line.received >= line.quantity ? (
        <Notice tone="good">Everything on this line has arrived.</Notice>
      ) : (
        <fieldset disabled={action.busy} style={{ display: 'contents' }}>
          {line.arrivals.length === 0 && (
            <Choice
              label="What are they?"
              value={type}
              options={[
                ['asset', 'Assets, one by one'],
                ['consumable', 'A consumable'],
              ]}
              onChange={setChosen}
            />
          )}
          <Where id={id} lineId={lineId} into={destination} choosing={choosing} onChoose={setChoosing} />
          <Problem text={placeError} />
          <fieldset disabled={choosing} style={{ display: 'contents' }}>
            {type === 'consumable' ? <Supply {...shared} /> : into && <Unit {...shared} />}
          </fieldset>
        </fieldset>
      )}
      {done.length > 0 && (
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
  order: Order;
  line: OrderLine;
  into: Thing | null;
  action: ReturnType<typeof useAction>;
  /** The name, once someone has changed it. */
  typed: string | undefined;
  suggested: string;
  onName: (name: string) => void;
  onDone: (thing: Reference, note: string) => Promise<void>;
}

interface UnitDraft {
  product: Product | null;
  typeName: string;
  vendor: string;
  model: string;
  partNumbers: string;
  identifiers: string;
  serialNumber: string;
  serialUnknown: boolean;
  assetTag: string;
}

const EMPTY: UnitDraft = {
  product: null,
  typeName: '',
  vendor: '',
  model: '',
  partNumbers: '',
  identifiers: '',
  serialNumber: '',
  serialUnknown: false,
  assetTag: '',
};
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

function apply(draft: UnitDraft, { field, value, product, before = '', previousProduct, unknownSerial }: Proposal, isWanted: boolean): UnitDraft {
  switch (field) {
    case 'product':
      if (!isWanted && draft.product?.id !== product?.id) return draft;
      return { ...draft, product: isWanted ? product! : previousProduct ?? null };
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
function Unit({ order, line, into, action, typed, suggested, onName, onDone }: StepProps) {
  const [unit, setDraft] = useDraft<UnitDraft>('unit', EMPTY);
  const draft = line.product ? { ...unit, product: line.product, partNumbers: '' } : unit;
  // Once the type has a name, that says more than the text on the receipt.
  const name = typed ?? (draft.product || draft.typeName.trim() ? '' : suggested);
  const [requestId] = useDraft('unit request', crypto.randomUUID());
  const checked = useRef<string>(undefined);
  const [taken, setTaken] = useState<Thing>();
  const [hint, setHint] = useState<string>();
  const [options, setOptions] = useState<ScannedNumbers>();
  const [checkedProduct, setCheckedProduct] = useDraft('product barcode', '');
  const piece = linesOf(draft.identifiers).map(pieceLabel).find(Boolean);
  const field = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const { busy, error, run } = action;
  const unnamed = defaultName({ type: 'asset', product: typeOf({ ...draft, name }) });
  const change = (next: Partial<UnitDraft>) => setDraft((before) => ({ ...before, ...next }));
  const login = useFactoryFields();
  const label = useLabelPhotos({
    form: 'Receive',
    product: draft.product,
    unknownSerial: draft.serialUnknown ? draft.serialNumber : undefined,
    login,
    fields: line.product ? UNIT_FIELDS : [...UNIT_FIELDS, ...TYPE_FIELDS],
    contentOf: (field) => contentOf(draft, field),
    onDecide: (proposal, isWanted) => setDraft((before) => apply(before, proposal, isWanted)),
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
    setTaken(undefined);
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
      setCheckedProduct(product);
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
    setTaken(undefined);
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

  const link = (thing: Thing) =>
    run(async () => {
      await api.link(order.id, line.id, thing.id);
      await onDone(thing, 'Was already here');
    });
  const receive = (serialNumber: string, isAnother = false) =>
    run(async () => {
      if (!into) throw new Error('Choose a place first.');
      if (label.isReading) throw new Error('The photo is still being read. Try again in a moment.');
      const numbers = JSON.stringify([serialNumber, draft.identifiers]);
      if (!isAnother && checked.current !== numbers) {
        for (const number of [serialNumber, ...linesOf(draft.identifiers)]) {
          const same = unitKey(number) && (await api.scan(number)).find((thing) => isUnitNumberOf(number, thing));
          if (same) return setTaken(same);
        }
      }
      checked.current = numbers;
      const received = await api.receive(order.id, line.id, {
        as: 'asset',
        name,
        parent: into.id,
        serialNumber,
        assetTag: draft.assetTag,
        ...login.patch,
        identifiers: linesOf(draft.identifiers),
        product: typeToSave({ ...draft, name }),
      }, requestId);
      await keepPhotos(received.id, label.photos);
      await onDone(received, describeSerial(received));
    });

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
          onText: (serialNumber) => {
            change({ serialNumber });
            setTaken(undefined);
          },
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
      <Problem text={error} />
      {taken && (
        <Notice tone="warn">
          <p>{samePiece ? isHere ? 'Same piece. Already received.' : 'This piece is already in binventory.'
            : isHere ? 'You have already received this one.' : 'This number is already in binventory. Is it the same thing?'}</p>
          <ul class="rows">
            <ThingRow thing={taken} />
          </ul>
          <div class="buttons">
            {!isHere && (
              <button type="button" class="primary" disabled={busy} onClick={() => link(taken)}>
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
            setTaken(undefined);
            setHint(undefined);
          }} />
          Unknown
        </label>
      </div>
      <Field label="Name">
        <input type="text" autocomplete="off" placeholder={unnamed} value={name} onInput={(event) => onName(event.currentTarget.value)} />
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
function Supply({ order, line, into, action, typed, suggested, onName, onDone }: StepProps) {
  const name = typed ?? suggested;
  const open = line.quantity - line.received;
  const [amount, setAmount] = useDraft('amount', open);
  const [requestId] = useDraft('supply request', crypto.randomUUID());
  const [target, setTarget] = useState<Reference | undefined>(line.arrivals.find(({ type }) => type === 'consumable'));
  useReloadLoss(target?.id !== line.arrivals.find(({ type }) => type === 'consumable')?.id && 'your choice of stock to receive');
  const { data: held, error: stockError } = useServer({ ...queries.thing(target?.id ?? ''), enabled: !!target });
  const stock = held?.thing;
  const { busy, error, run } = action;
  const quantity = Math.min(amount, open);
  const receive = (input: Parameters<typeof api.receive>[2]) =>
    run(async () => onDone(await api.receive(order.id, line.id, input, requestId), `${quantity} added`));
  return (
    <>
      <Section title="How many arrived?">
        <Stepper label="amount" value={quantity} onChange={setAmount} />
      </Section>
      {target ? (
        <>
          <Problem text={stockError} />
          {stock?.id === target.id && (
            <AddTo key={stock.id} stock={stock} into={into} quantity={quantity} busy={busy} onAdd={receive}>
              <button type="button" onClick={() => setTarget(undefined)}>
                Add to something else
              </button>
            </AddTo>
          )}
        </>
      ) : (
        <>
          <Section title="Add to one you have">
            <ThingPicker
              camera={!!into}
              paused={busy}
              label="Name, code or barcode"
              check={(thing) => (thing.type === 'consumable' ? null : { text: 'Only a consumable has a quantity.' })}
              onPick={setTarget}
            />
          </Section>
          <Section title="Or start a new one">
            <Field label="Name">
              <input type="text" autocomplete="off" placeholder={defaultName({ type: 'consumable', product: null })} value={name} onInput={(event) => onName(event.currentTarget.value)} />
            </Field>
            <button
              type="button"
              class="primary wide"
              disabled={busy || !into}
              onClick={() => into && receive({ as: 'consumable', name, parent: into.id, quantity })}
            >
              {into ? <Names text={`Add ${quantity} to ${tagged(into)}`} /> : 'Choose a place first'}
            </button>
          </Section>
        </>
      )}
      <Problem text={error} />
    </>
  );
}
